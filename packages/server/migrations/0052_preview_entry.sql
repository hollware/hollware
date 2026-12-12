CREATE TABLE `__new_preview_grants` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`changeset_id` text,
	`entry_id` text,
	`generation` integer NOT NULL,
	`origin` text NOT NULL,
	`hash` text NOT NULL,
	`expires_at` text NOT NULL,
	`redeemed_at` text,
	`created_by` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "preview_grants_target" CHECK(("changeset_id" is null) <> ("entry_id" is null))
);
--> statement-breakpoint
INSERT INTO `__new_preview_grants`("id", "site_id", "changeset_id", "entry_id", "generation", "origin", "hash", "expires_at", "redeemed_at", "created_by", "created_at", "updated_at") SELECT "id", "site_id", "changeset_id", NULL, "generation", "origin", "hash", "expires_at", "redeemed_at", "created_by", "created_at", "updated_at" FROM `preview_grants`;--> statement-breakpoint
DROP TABLE `preview_grants`;--> statement-breakpoint
ALTER TABLE `__new_preview_grants` RENAME TO `preview_grants`;--> statement-breakpoint
CREATE INDEX `preview_grants_expiry` ON `preview_grants` (`expires_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `preview_grants_id_site` ON `preview_grants` (`id`,`site_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `preview_grants_hash` ON `preview_grants` (`hash`);