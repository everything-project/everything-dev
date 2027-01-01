CREATE TABLE "server_delegate_key" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"user_code_hash" text NOT NULL,
	"public_key" text NOT NULL,
	"encrypted_private_key" text NOT NULL,
	"iv" text NOT NULL,
	"account_id" text,
	"network" text,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "server_delegate_key" ADD CONSTRAINT "server_delegate_key_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "serverDelegateKey_userCodeHash_uidx" ON "server_delegate_key" USING btree ("user_code_hash");