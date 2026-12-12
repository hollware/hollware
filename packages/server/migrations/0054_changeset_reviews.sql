CREATE TABLE `changeset_reviews` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`changeset_id` text NOT NULL,
	`generation` integer NOT NULL,
	`hash` text NOT NULL,
	`status` text NOT NULL,
	`requested_by` text NOT NULL,
	`decided_by` text,
	`decided_at` text,
	`decision` integer,
	`base_release_id` text,
	`base_activation_seq` integer,
	`note` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`changeset_id`,`site_id`) REFERENCES `changesets`(`id`,`site_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`requested_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`decided_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "changeset_reviews_status" CHECK("changeset_reviews"."status" IN ('pending', 'approved', 'changes_requested', 'rejected', 'cancelled')),
	CONSTRAINT "changeset_reviews_decided" CHECK(("changeset_reviews"."status" IN ('pending', 'cancelled')) = ("changeset_reviews"."decision" IS NULL) AND ("changeset_reviews"."decision" IS NULL) = ("changeset_reviews"."decided_by" IS NULL) AND ("changeset_reviews"."decided_by" IS NULL) = ("changeset_reviews"."decided_at" IS NULL)),
	CONSTRAINT "changeset_reviews_base" CHECK(("changeset_reviews"."status" = 'approved') = ("changeset_reviews"."base_activation_seq" IS NOT NULL) AND "changeset_reviews"."base_release_id" IS NULL)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `changeset_reviews_pending` ON `changeset_reviews` (`site_id`,`changeset_id`) WHERE "changeset_reviews"."status" = 'pending';--> statement-breakpoint
CREATE UNIQUE INDEX `changeset_reviews_decision` ON `changeset_reviews` (`site_id`,`changeset_id`,`decision`);--> statement-breakpoint
CREATE UNIQUE INDEX `changeset_reviews_id_site` ON `changeset_reviews` (`id`,`site_id`);--> statement-breakpoint
CREATE TRIGGER `changesets_abandon_reviews`
AFTER UPDATE OF `status` ON `changesets`
WHEN OLD.`status` = 'open' AND NEW.`status` = 'abandoned'
BEGIN
	UPDATE `changeset_reviews` SET `status` = 'cancelled', `updated_at` = NEW.`updated_at` WHERE `site_id` = NEW.`site_id` AND `changeset_id` = NEW.`id` AND `status` = 'pending';
END;--> statement-breakpoint
CREATE TRIGGER `changeset_reviews_insert_fence`
BEFORE INSERT ON `changeset_reviews`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = NEW.`site_id` AND `store` <> 'd1')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;--> statement-breakpoint
CREATE TRIGGER `changeset_reviews_update_fence`
BEFORE UPDATE ON `changeset_reviews`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = NEW.`site_id` AND `store` <> 'd1')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;--> statement-breakpoint
CREATE TRIGGER `changeset_reviews_delete_fence`
BEFORE DELETE ON `changeset_reviews`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = OLD.`site_id` AND `store` = 'moving')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;
