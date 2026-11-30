CREATE TABLE "access_request" (
	"id" text PRIMARY KEY NOT NULL,
	"code" text,
	"email" text,
	"userId" text,
	"token" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"deviceHint" text,
	"userAgent" text,
	"ipHash" text,
	"createdAt" timestamp DEFAULT now() NOT NULL,
	"decidedAt" timestamp,
	"sessionToken" text
);
--> statement-breakpoint
CREATE TABLE "access_session" (
	"id" text PRIMARY KEY NOT NULL,
	"sessionToken" text NOT NULL,
	"requestId" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"transactionUsed" boolean DEFAULT false NOT NULL,
	"pdfGenerated" boolean DEFAULT false NOT NULL,
	"createdAt" timestamp DEFAULT now() NOT NULL,
	"logoutAt" timestamp,
	"endedAt" timestamp,
	"expiresAt" timestamp NOT NULL,
	CONSTRAINT "access_session_sessionToken_unique" UNIQUE("sessionToken")
);
--> statement-breakpoint
ALTER TABLE "bank_account" ADD COLUMN "productLabel" text;--> statement-breakpoint
ALTER TABLE "bank_account" ADD COLUMN "holderAddressLine1" text;--> statement-breakpoint
ALTER TABLE "bank_account" ADD COLUMN "holderAddressLine2" text;--> statement-breakpoint
ALTER TABLE "bank_account" ADD COLUMN "holderAddressLine3" text;--> statement-breakpoint
ALTER TABLE "transaction" ADD COLUMN "isSuperadmin" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "access_session" ADD CONSTRAINT "access_session_requestId_access_request_id_fk" FOREIGN KEY ("requestId") REFERENCES "public"."access_request"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_access_request_status" ON "access_request" USING btree ("status");--> statement-breakpoint
CREATE INDEX "idx_access_request_createdAt" ON "access_request" USING btree ("createdAt");--> statement-breakpoint
CREATE INDEX "idx_access_request_email" ON "access_request" USING btree ("email");--> statement-breakpoint
CREATE INDEX "idx_access_session_sessionToken" ON "access_session" USING btree ("sessionToken");--> statement-breakpoint
CREATE INDEX "idx_access_session_requestId" ON "access_session" USING btree ("requestId");