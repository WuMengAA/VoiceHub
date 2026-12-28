CREATE TABLE "StelarithAccountBinding" (
	"id" serial PRIMARY KEY NOT NULL,
	"userId" integer NOT NULL,
	"stelarithUserId" text,
	"stelarithUsername" text NOT NULL,
	"displayName" text,
	"campusName" text,
	"boundAt" timestamp with time zone DEFAULT now() NOT NULL,
	"verifiedAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "StelarithBridgeConfig" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"baseUrl" text DEFAULT '' NOT NULL,
	"bridgeToken" text DEFAULT '' NOT NULL,
	"lastSyncAt" timestamp with time zone,
	"lastSyncDigest" text,
	"lastSyncStatus" text,
	"lastSyncSummary" text,
	"updatedAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "StelarithAccountBinding" ADD CONSTRAINT "StelarithAccountBinding_userId_User_id_fk" FOREIGN KEY ("userId") REFERENCES "public"."User"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "StelarithAccountBinding_userId_unique" ON "StelarithAccountBinding" USING btree ("userId");--> statement-breakpoint
CREATE UNIQUE INDEX "StelarithAccountBinding_username_unique" ON "StelarithAccountBinding" USING btree ("stelarithUsername");