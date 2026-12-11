CREATE TABLE `changesets` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`title` text NOT NULL,
	`status` text NOT NULL,
	`actor_kind` text NOT NULL,
	`actor_user_id` text NOT NULL,
	`actor_token_id` text,
	`actor_meta` text,
	`abandoned_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`actor_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`actor_token_id`,`site_id`) REFERENCES `tokens`(`id`,`site_id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "changesets_status" CHECK("changesets"."status" IN ('open', 'abandoned')),
	CONSTRAINT "changesets_abandoned" CHECK(("changesets"."status" = 'abandoned') = ("changesets"."abandoned_at" IS NOT NULL)),
	CONSTRAINT "changesets_actor_kind" CHECK("changesets"."actor_kind" IN ('token', 'user', 'oauth_client')),
	CONSTRAINT "changesets_json" CHECK("changesets"."actor_meta" IS NULL OR json_valid("changesets"."actor_meta"))
);
--> statement-breakpoint
CREATE INDEX `changesets_list` ON `changesets` (`site_id`,`status`,`created_at`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `changesets_id_site` ON `changesets` (`id`,`site_id`);--> statement-breakpoint
CREATE TRIGGER `changesets_insert_fence`
BEFORE INSERT ON `changesets`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = NEW.`site_id` AND `store` <> 'd1')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;--> statement-breakpoint
CREATE TRIGGER `changesets_update_fence`
BEFORE UPDATE ON `changesets`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = NEW.`site_id` AND `store` <> 'd1')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;--> statement-breakpoint
CREATE TRIGGER `changesets_delete_fence`
BEFORE DELETE ON `changesets`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = OLD.`site_id` AND `store` = 'moving')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;
