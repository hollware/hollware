CREATE TABLE `preview_grants` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`changeset_id` text NOT NULL,
	`generation` integer NOT NULL,
	`origin` text NOT NULL,
	`hash` text NOT NULL,
	`expires_at` text NOT NULL,
	`redeemed_at` text,
	`created_by` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `preview_grants_expiry` ON `preview_grants` (`expires_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `preview_grants_id_site` ON `preview_grants` (`id`,`site_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `preview_grants_hash` ON `preview_grants` (`hash`);