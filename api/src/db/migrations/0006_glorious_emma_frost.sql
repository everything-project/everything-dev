CREATE TABLE "alchemy_state" (
	"stack" text NOT NULL,
	"stage" text NOT NULL,
	"key" text NOT NULL,
	"value" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "alchemy_state_stack_stage_key_pk" PRIMARY KEY("stack","stage","key")
);
