CREATE TABLE "build_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"namespace" text NOT NULL,
	"source" text NOT NULL,
	"release" text NOT NULL,
	"state" text DEFAULT 'queued' NOT NULL,
	"lease_heartbeat_at" timestamp with time zone,
	"result_ref" text,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "build_jobs_source_release_key" UNIQUE("source","release")
);
