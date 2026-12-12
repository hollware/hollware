CREATE TABLE `activation_jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`changeset_id` text NOT NULL,
	`key` text NOT NULL,
	`run_at` text NOT NULL,
	`state` text NOT NULL,
	`write` text NOT NULL,
	`failure` text,
	`release_id` text,
	`actor_kind` text NOT NULL,
	`actor_user_id` text NOT NULL,
	`actor_token_id` text,
	`actor_meta` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`actor_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "activation_jobs_state" CHECK("activation_jobs"."state" IN ('scheduled', 'done', 'failed', 'cancelled')),
	CONSTRAINT "activation_jobs_done" CHECK(("activation_jobs"."state" = 'done') = ("activation_jobs"."release_id" IS NOT NULL)),
	CONSTRAINT "activation_jobs_failed" CHECK(("activation_jobs"."state" = 'failed') = ("activation_jobs"."failure" IS NOT NULL)),
	CONSTRAINT "activation_jobs_actor_kind" CHECK("activation_jobs"."actor_kind" IN ('token', 'user', 'oauth_client')),
	CONSTRAINT "activation_jobs_json" CHECK(json_valid("activation_jobs"."write") AND ("activation_jobs"."actor_meta" IS NULL OR json_valid("activation_jobs"."actor_meta")))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `activation_jobs_scheduled` ON `activation_jobs` (`site_id`,`changeset_id`) WHERE "activation_jobs"."state" = 'scheduled';--> statement-breakpoint
CREATE INDEX `activation_jobs_due` ON `activation_jobs` (`site_id`,`state`,`run_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `activation_jobs_id_site` ON `activation_jobs` (`id`,`site_id`);--> statement-breakpoint
CREATE TRIGGER `activation_jobs_insert_fence`
BEFORE INSERT ON `activation_jobs`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = NEW.`site_id` AND `store` <> 'd1')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;--> statement-breakpoint
CREATE TRIGGER `activation_jobs_update_fence`
BEFORE UPDATE ON `activation_jobs`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = NEW.`site_id` AND `store` <> 'd1')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;--> statement-breakpoint
CREATE TRIGGER `activation_jobs_delete_fence`
BEFORE DELETE ON `activation_jobs`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = OLD.`site_id` AND `store` = 'moving')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;
