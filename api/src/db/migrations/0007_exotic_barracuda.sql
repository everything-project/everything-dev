CREATE TABLE "source_blobs" (
	"digest" text PRIMARY KEY NOT NULL,
	"bytes" text NOT NULL,
	"size" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "source_snapshots" (
	"ref" text PRIMARY KEY NOT NULL,
	"seq" bigserial NOT NULL,
	"namespace" text NOT NULL,
	"account" text NOT NULL,
	"gateway" text NOT NULL,
	"manifest" text NOT NULL,
	"file_count" integer NOT NULL,
	"total_bytes" integer NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
