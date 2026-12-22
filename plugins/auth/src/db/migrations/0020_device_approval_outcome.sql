CREATE TABLE "device_approval_outcome" (
	"id" text PRIMARY KEY NOT NULL,
	"user_code_hash" text NOT NULL,
	"client_id" text NOT NULL,
	"status" text NOT NULL,
	"reason" text,
	"detail" text,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "deviceApprovalOutcome_userCodeHash_uidx" ON "device_approval_outcome" USING btree ("user_code_hash");
