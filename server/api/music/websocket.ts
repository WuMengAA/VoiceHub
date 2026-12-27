import { createError, defineEventHandler, getQuery } from 'h3'
import { db, users } from '~/drizzle/db'
import { eq } from 'drizzle-orm'
import { JWTEnhanced } from '~~/server/utils/jwt-enhanced'
import {
  getSystemSettingsCached,
  resolveRequirePasswordChange
} from '~~/server/utils/system-settings-helper'
import { createApiError } from '~~/server/utils/apiError'
import {
  getBroadcastSnapshot,
  syncBroadcastSession,
  type BroadcastSnapshot
} from '~~/server/utils/broadcast-state'
import { removeListener, touchListener } from '~~/server/utils/broadcast-listeners'
import { isServerlessRuntime } from '~~/server/utils/serverless-runtime'
import { getServerTimestamp } from '~~/server/utils/serverTime'

// 存储WebSocket连接
const musicConnections = new Map<string, any>()

// 自动连播开关的短缓存：心跳每 30 秒触发一次自检，没必要每次都去查库
const AUTO_ADVANCE_CACHE_MS = 10_000
let autoAdvanceCache: { at: number; value: boolean } | null = null

async function resolveAutoAdvance(): Promise<boolean> {
  if (autoAdvanceCache && Date.now() - autoAdvanceCache.at < AUTO_ADVANCE_CACHE_MS) {
    return autoAdvanceCache.value
  }
  const settings = await getSystemSettingsCached()
  const value = settings?.broadcastAutoAdvance === true
  autoAdvanceCache = { at: Date.now(), value }
  return value
}

// 音乐状态接口
interface MusicState {
  songId?: number
  isPlaying: boolean
  position: number
  duration: number
  volume: number
  playlistIndex?: number
  timestamp: number
}

// 向所有连接推送一条 SSE 消息，并顺带清理已断开的连接
function pushToConnections(payload: object, label: string) {
  const message = JSON.stringify(payload)
  const deadConnections: string[] = []

  musicConnections.forEach((connection, id) => {
    try {
      // 检查连接是否仍然有效
      if (connection.destroyed || connection.writableEnded) {
        deadConnections.push(id)
        return
      }

      connection.write(`data: ${message}\n\n`)
    } catch (error) {
      // 忽略常见的连接错误，避免日志污染
      if (error.code !== 'ECONNRESET' && error.code !== 'EPIPE' && error.code !== 'ENOTFOUND') {
        console.error(`Failed to send ${label} to connection ${id}:`, error.message)
      }
      deadConnections.push(id)
    }
  })

  // 清理死连接
  deadConnections.forEach((id) => musicConnections.delete(id))
}

// 广播音乐状态到所有连接的客户端
export function broadcastMusicState(state: MusicState) {
  pushToConnections({ type: 'music_state_update', data: state }, 'music state')
}

// 发送播放列表更新
export function broadcastPlaylistUpdate(playlist: any[]) {
  pushToConnections({ type: 'playlist_update', data: { playlist } }, 'playlist update')
}

// 发送歌曲切换通知
export function broadcastSongChange(songInfo: any) {
  pushToConnections({ type: 'song_change', data: songInfo }, 'song change')
}

// 广播校园广播「正在播放」状态；snapshot 为 null 表示广播已结束
export function broadcastBroadcastState(snapshot: BroadcastSnapshot | null) {
  pushToConnections({ type: 'broadcast_state', data: snapshot }, 'broadcast state')
}

// WebSocket事件处理器
export default defineEventHandler(async (event) => {
  // serverless 实例内存隔离且函数定期回收，SSE 广播不可达，挂连接只会空耗函数时长
  if (isServerlessRuntime()) {
    throw createError({ statusCode: 410, message: '当前部署不支持 SSE 长连接' })
  }
  // 获取查询参数
  const query = getQuery(event)
  const token = query.token as string

  // 验证token（可选，根据需要决定是否需要认证）
  let userId: number | null = null
  if (token) {
    try {
      const decoded = JWTEnhanced.verifyToken(token)
      const userResult = await db
        .select({
          id: users.id,
          status: users.status,
          passwordChangedAt: users.passwordChangedAt,
          forcePasswordChange: users.forcePasswordChange,
          tokenVersion: users.tokenVersion
        })
        .from(users)
        .where(eq(users.id, decoded.userId))
        .limit(1)
      const user = userResult[0]

      // 失效会话降级为匿名收听，保持公共播放页/信息屏可用；仅对有效登录态执行强制改密门控。
      if (user && user.status === 'active' && (decoded.tokenVersion ?? 0) === user.tokenVersion) {
        if (await resolveRequirePasswordChange(user)) {
          throw createApiError(403, 'AUTH_PASSWORD_CHANGE_REQUIRED', '请先完成密码修改', {
            requirePasswordChange: true
          })
        }
        userId = user.id
      } else {
        console.warn('音乐 SSE 连接会话已失效，降级为匿名连接')
      }
    } catch (error) {
      if (error && typeof error === 'object' && 'statusCode' in error) {
        throw error
      }
      // 令牌无法解码时同样降级匿名，避免残留失效 Cookie 导致重连循环持续报错。
      console.warn('音乐 SSE 连接令牌无效，降级为匿名连接:', error)
    }
  }

  // 生成连接ID
  const connectionId = `music_${getServerTimestamp()}_${Math.random().toString(36).substr(2, 9)}`

  // 收听者标识：登录用户按 userId 归并，匿名按连接 ID 归并，
  // 客户端心跳（/api/music/broadcast/listeners）带上它就能复用同一条登记
  const listenerKey = userId !== null ? `user:${userId}` : `anon:${connectionId}`
  const listenersEnabled =
    (await getSystemSettingsCached())?.broadcastListenersEnabled !== false
  if (listenersEnabled) {
    touchListener(listenerKey)
  }

  // 设置SSE头
  const response = event.node.res
  response.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Cache-Control',
    'X-Accel-Buffering': 'no'
  })

  // 发送连接成功消息
  response.write(
    `data: ${JSON.stringify({
      type: 'connection_established',
      data: {
        connectionId,
        userId,
listenerKey,
        listenersEnabled,
        timestamp: getServerTimestamp()
      }
    })}\n\n`
  )

  // 新订阅者立即拿到当前广播状态，无需等待下一次上报（学生端首屏与中途进入都能对齐）。
  // 顺带做一次连播自检：播控端掉线期间曲目可能早已播完，这里补上自动切歌再下发
  const autoAdvance = await resolveAutoAdvance()
  const initialSession = syncBroadcastSession({ autoAdvance })
  response.write(
    `data: ${JSON.stringify({
      type: 'broadcast_state',
      data: initialSession.snapshot ?? getBroadcastSnapshot()
    })}\n\n`
  )

  // 存储连接
  musicConnections.set(connectionId, response)

  // 监听客户端断开连接（改进错误处理）
  const cleanup = () => {
    if (musicConnections.has(connectionId)) {
      musicConnections.delete(connectionId)
    }
    removeListener(listenerKey)
    if (heartbeatInterval) {
      clearInterval(heartbeatInterval)
    }
  }

  response.on('close', cleanup)
  response.on('error', (error) => {
    // 忽略常见的连接错误
    if (error.code !== 'ECONNRESET' && error.code !== 'EPIPE') {
      console.error(`Music WebSocket connection ${connectionId} error:`, error.message)
    }
    cleanup()
  })

  event.node.req.on('close', cleanup)
  event.node.req.on('error', (error) => {
    // 忽略常见的连接错误
    if (error.code !== 'ECONNRESET' && error.code !== 'EPIPE') {
      console.error(`Music WebSocket request ${connectionId} error:`, error.message)
    }
    cleanup()
  })

  // 定期发送心跳（改进错误处理）。
  // 间隔 45s：Vercel 等 serverless 平台对函数最长执行时间有上限（本项目配 60s），
  // 连接期的心跳次数从 2 次降到 1 次，省一半的服务端自检开销；
  // 收听者续期仍有客户端每 30s 的独立心跳兜底，不影响在线人数统计。
  const heartbeatInterval = setInterval(async () => {
    if (!musicConnections.has(connectionId)) {
      clearInterval(heartbeatInterval)
      return
    }

    try {
      // 检查连接状态
      if (response.destroyed || response.writableEnded) {
        cleanup()
        return
      }

      // 心跳里做连播自检：广播在推进时即使没人上报，也要在这里把下一首顶上去
      if (listenersEnabled) {
        touchListener(listenerKey)
      }
      const session = syncBroadcastSession({ autoAdvance: await resolveAutoAdvance() })
      if (session.changed) {
        pushToConnections({ type: 'broadcast_state', data: session.snapshot }, 'broadcast state')
      }

      response.write(
        `data: ${JSON.stringify({
          type: 'heartbeat',
          data: { timestamp: getServerTimestamp() }
        })}\n\n`
      )
    } catch (error) {
      // 忽略常见的连接错误
      if (error.code !== 'ECONNRESET' && error.code !== 'EPIPE') {
        console.error(`Heartbeat failed for connection ${connectionId}:`, error.message)
      }
      cleanup()
    }
  }, 45000) // 每45秒发送一次心跳
})
