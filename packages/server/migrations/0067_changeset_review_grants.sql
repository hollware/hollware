PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_agent_grants` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`user_id` text NOT NULL,
	`agent` text NOT NULL,
	`review_id` text,
	`hash` text NOT NULL,
	`scopes` text NOT NULL,
	`expires_at` text NOT NULL,
	`revoked_at` text,
	`kind` text DEFAULT 'event' NOT NULL,
	`member_id` text,
	`issued_by` text,
	`issuer_member_id` text,
	`intent` text,
	`limits` text,
	`changeset_id` text,
	`generation` integer,
	`changeset_hash` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "agent_grants_kind" CHECK("__new_agent_grants"."kind" IN ('event', 'delegation', 'changeset_review') AND ("__new_agent_grants"."kind" = 'event' OR ("__new_agent_grants"."member_id" IS NOT NULL AND "__new_agent_grants"."issued_by" IS NOT NULL AND "__new_agent_grants"."issuer_member_id" IS NOT NULL AND "__new_agent_grants"."limits" IS NOT NULL AND json_valid("__new_agent_grants"."limits"))) AND ("__new_agent_grants"."kind" = 'changeset_review') = ("__new_agent_grants"."changeset_id" IS NOT NULL AND "__new_agent_grants"."review_id" IS NOT NULL AND "__new_agent_grants"."generation" IS NOT NULL AND "__new_agent_grants"."changeset_hash" IS NOT NULL)),
	CONSTRAINT "agent_grants_scopes" CHECK(json_valid("__new_agent_grants"."scopes") AND json_type("__new_agent_grants"."scopes") = 'array')
);
--> statement-breakpoint
INSERT INTO `__new_agent_grants`("id", "site_id", "user_id", "agent", "review_id", "hash", "scopes", "expires_at", "revoked_at", "kind", "member_id", "issued_by", "issuer_member_id", "intent", "limits", "created_at", "updated_at") SELECT "id", "site_id", "user_id", "agent", "review_id", "hash", "scopes", "expires_at", "revoked_at", "kind", "member_id", "issued_by", "issuer_member_id", "intent", "limits", "created_at", "updated_at" FROM `agent_grants`;--> statement-breakpoint
DROP TABLE `agent_grants`;--> statement-breakpoint
ALTER TABLE `__new_agent_grants` RENAME TO `agent_grants`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `agent_grants_issuer` ON `agent_grants` (`site_id`,`issued_by`);--> statement-breakpoint
CREATE INDEX `agent_grants_expiry` ON `agent_grants` (`expires_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `agent_grants_id_site` ON `agent_grants` (`id`,`site_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `agent_grants_hash` ON `agent_grants` (`hash`);