ALTER TABLE `sites` ADD `release_id` text;--> statement-breakpoint
CREATE TABLE `production_changes` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`seq` integer NOT NULL,
	`subject` text NOT NULL,
	`subject_id` text NOT NULL,
	`entry_id` text NOT NULL,
	`before` text,
	`after` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "production_changes_subject_kind" CHECK("production_changes"."subject" IN ('entry', 'redirect')),
	CONSTRAINT "production_changes_json" CHECK(("production_changes"."before" IS NULL OR json_valid("production_changes"."before")) AND ("production_changes"."after" IS NULL OR json_valid("production_changes"."after")) AND ("production_changes"."before" IS NOT NULL OR "production_changes"."after" IS NOT NULL))
);--> statement-breakpoint
CREATE INDEX `production_changes_seq` ON `production_changes` (`site_id`,`seq`);--> statement-breakpoint
CREATE INDEX `production_changes_subject` ON `production_changes` (`site_id`,`subject`,`subject_id`,`seq`);--> statement-breakpoint
CREATE UNIQUE INDEX `production_changes_id_site` ON `production_changes` (`id`,`site_id`);--> statement-breakpoint
CREATE TABLE `releases` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`seq` integer NOT NULL,
	`previous_id` text,
	`kind` text NOT NULL,
	`changeset_id` text,
	`review_id` text,
	`generation` integer,
	`hash` text,
	`created_by` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "releases_kind" CHECK("releases"."kind" IN ('genesis', 'changeset', 'rollback')),
	CONSTRAINT "releases_chain" CHECK(("releases"."kind" = 'genesis') = ("releases"."previous_id" IS NULL) AND ("releases"."kind" = 'genesis') = ("releases"."created_by" IS NULL)),
	CONSTRAINT "releases_changeset" CHECK(("releases"."kind" = 'changeset') = ("releases"."changeset_id" IS NOT NULL) AND ("releases"."changeset_id" IS NULL) = ("releases"."review_id" IS NULL) AND ("releases"."changeset_id" IS NULL) = ("releases"."generation" IS NULL) AND ("releases"."changeset_id" IS NULL) = ("releases"."hash" IS NULL))
);--> statement-breakpoint
CREATE INDEX `releases_seq` ON `releases` (`site_id`,`seq`);--> statement-breakpoint
CREATE UNIQUE INDEX `releases_id_site` ON `releases` (`id`,`site_id`);--> statement-breakpoint
DROP TRIGGER `entries_activation_seq_update`;--> statement-breakpoint
DROP TRIGGER `redirects_activation_seq_insert`;--> statement-breakpoint
DROP TRIGGER `redirects_activation_seq_delete`;--> statement-breakpoint
CREATE TRIGGER `entries_production_change`
AFTER UPDATE ON `entries`
WHEN (OLD.`published_rev` IS NOT NULL OR NEW.`published_rev` IS NOT NULL) AND (NEW.`published_rev` IS NOT OLD.`published_rev` OR NEW.`slug_path` IS NOT OLD.`slug_path` OR NEW.`position` IS NOT OLD.`position` OR NEW.`translation_group` IS NOT OLD.`translation_group`)
BEGIN
	UPDATE `sites` SET `activation_seq` = `activation_seq` + 1 WHERE `id` = NEW.`site_id`;
	INSERT INTO `production_changes` (`id`, `site_id`, `seq`, `subject`, `subject_id`, `entry_id`, `before`, `after`, `created_at`, `updated_at`)
	SELECT 'pch_' || upper(hex(randomblob(13))), NEW.`site_id`, `activation_seq`, 'entry', NEW.`id`, NEW.`id`, json_object('status', OLD.`status`, 'publishedRev', OLD.`published_rev`, 'publishedAt', OLD.`published_at`, 'publishedSortKey', OLD.`published_sort_key`, 'slug', OLD.`slug`, 'slugPath', OLD.`slug_path`, 'parentId', OLD.`parent_id`, 'position', OLD.`position`, 'translationGroup', OLD.`translation_group`), json_object('status', NEW.`status`, 'publishedRev', NEW.`published_rev`, 'publishedAt', NEW.`published_at`, 'publishedSortKey', NEW.`published_sort_key`, 'slug', NEW.`slug`, 'slugPath', NEW.`slug_path`, 'parentId', NEW.`parent_id`, 'position', NEW.`position`, 'translationGroup', NEW.`translation_group`), NEW.`updated_at`, NEW.`updated_at`
	FROM `sites` WHERE `id` = NEW.`site_id`;
END;--> statement-breakpoint
CREATE TRIGGER `redirects_production_change_insert`
AFTER INSERT ON `redirects`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = NEW.`site_id` AND `store` = 'd1')
BEGIN
	UPDATE `sites` SET `activation_seq` = `activation_seq` + 1 WHERE `id` = NEW.`site_id`;
	INSERT INTO `production_changes` (`id`, `site_id`, `seq`, `subject`, `subject_id`, `entry_id`, `before`, `after`, `created_at`, `updated_at`)
	SELECT 'pch_' || upper(hex(randomblob(13))), NEW.`site_id`, `activation_seq`, 'redirect', NEW.`id`, NEW.`entry_id`, NULL, json_object('collection', NEW.`collection`, 'locale', NEW.`locale`, 'fromSlug', NEW.`from_slug`, 'fromPath', NEW.`from_path`, 'entryId', NEW.`entry_id`), NEW.`updated_at`, NEW.`updated_at`
	FROM `sites` WHERE `id` = NEW.`site_id`;
END;--> statement-breakpoint
CREATE TRIGGER `redirects_production_change_update`
AFTER UPDATE ON `redirects`
WHEN (NEW.`collection` IS NOT OLD.`collection` OR NEW.`locale` IS NOT OLD.`locale` OR NEW.`from_slug` IS NOT OLD.`from_slug` OR NEW.`from_path` IS NOT OLD.`from_path` OR NEW.`entry_id` IS NOT OLD.`entry_id`)
BEGIN
	UPDATE `sites` SET `activation_seq` = `activation_seq` + 1 WHERE `id` = NEW.`site_id`;
	INSERT INTO `production_changes` (`id`, `site_id`, `seq`, `subject`, `subject_id`, `entry_id`, `before`, `after`, `created_at`, `updated_at`)
	SELECT 'pch_' || upper(hex(randomblob(13))), NEW.`site_id`, `activation_seq`, 'redirect', NEW.`id`, NEW.`entry_id`, json_object('collection', OLD.`collection`, 'locale', OLD.`locale`, 'fromSlug', OLD.`from_slug`, 'fromPath', OLD.`from_path`, 'entryId', OLD.`entry_id`), json_object('collection', NEW.`collection`, 'locale', NEW.`locale`, 'fromSlug', NEW.`from_slug`, 'fromPath', NEW.`from_path`, 'entryId', NEW.`entry_id`), NEW.`updated_at`, NEW.`updated_at`
	FROM `sites` WHERE `id` = NEW.`site_id`;
END;--> statement-breakpoint
CREATE TRIGGER `redirects_production_change_delete`
AFTER DELETE ON `redirects`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = OLD.`site_id` AND `store` = 'd1')
BEGIN
	UPDATE `sites` SET `activation_seq` = `activation_seq` + 1 WHERE `id` = OLD.`site_id`;
	INSERT INTO `production_changes` (`id`, `site_id`, `seq`, `subject`, `subject_id`, `entry_id`, `before`, `after`, `created_at`, `updated_at`)
	SELECT 'pch_' || upper(hex(randomblob(13))), OLD.`site_id`, `activation_seq`, 'redirect', OLD.`id`, OLD.`entry_id`, json_object('collection', OLD.`collection`, 'locale', OLD.`locale`, 'fromSlug', OLD.`from_slug`, 'fromPath', OLD.`from_path`, 'entryId', OLD.`entry_id`), NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
	FROM `sites` WHERE `id` = OLD.`site_id`;
END;--> statement-breakpoint
CREATE TRIGGER `production_changes_immutable`
BEFORE UPDATE ON `production_changes`
BEGIN
	SELECT RAISE(ABORT, 'append-only: a change of production is never changed');
END;--> statement-breakpoint
CREATE TRIGGER `production_changes_no_delete`
BEFORE DELETE ON `production_changes`
WHEN (NOT EXISTS (SELECT 1 FROM `entry_purges` WHERE `site_id` = OLD.`site_id` AND `entry_id` = OLD.`entry_id`)) AND NOT EXISTS (SELECT 1 FROM `sites` WHERE `id` = OLD.`site_id` AND `store` = 'site')
BEGIN
	SELECT RAISE(ABORT, 'append-only: a change of production is never deleted');
END;--> statement-breakpoint
CREATE TRIGGER `production_changes_no_replace`
BEFORE INSERT ON `production_changes`
WHEN EXISTS (SELECT 1 FROM `production_changes` WHERE `id` = NEW.`id`)
BEGIN
	SELECT RAISE(ABORT, 'append-only: a change of production with this id already exists');
END;--> statement-breakpoint
CREATE TRIGGER `releases_immutable`
BEFORE UPDATE ON `releases`
WHEN NOT (
	EXISTS (SELECT 1 FROM `anonymizations` WHERE `site_id` = OLD.`site_id` AND `user_id` = OLD.`created_by`)
	AND NEW.`created_by` = 'usr_00000000000000000000000000'
	AND NEW.`id` IS OLD.`id` AND NEW.`site_id` IS OLD.`site_id` AND NEW.`seq` IS OLD.`seq` AND NEW.`previous_id` IS OLD.`previous_id` AND NEW.`kind` IS OLD.`kind` AND NEW.`changeset_id` IS OLD.`changeset_id` AND NEW.`review_id` IS OLD.`review_id` AND NEW.`generation` IS OLD.`generation` AND NEW.`hash` IS OLD.`hash` AND NEW.`created_at` IS OLD.`created_at` AND NEW.`updated_at` IS OLD.`updated_at`
)
BEGIN
	SELECT RAISE(ABORT, 'append-only: a release is never changed');
END;--> statement-breakpoint
CREATE TRIGGER `releases_no_delete`
BEFORE DELETE ON `releases`
WHEN NOT EXISTS (SELECT 1 FROM `sites` WHERE `id` = OLD.`site_id` AND `store` = 'site')
BEGIN
	SELECT RAISE(ABORT, 'append-only: a release is never deleted');
END;--> statement-breakpoint
CREATE TRIGGER `releases_no_replace`
BEFORE INSERT ON `releases`
WHEN EXISTS (SELECT 1 FROM `releases` WHERE `id` = NEW.`id`)
BEGIN
	SELECT RAISE(ABORT, 'append-only: a release with this id already exists');
END;--> statement-breakpoint
DROP TRIGGER `changeset_items_insert_fence`;--> statement-breakpoint
DROP TRIGGER `changeset_items_delete_fence`;--> statement-breakpoint
DROP TRIGGER `changeset_items_generation_insert`;--> statement-breakpoint
DROP TRIGGER `changeset_items_generation_update`;--> statement-breakpoint
DROP TRIGGER `changesets_abandon_reviews`;--> statement-breakpoint
CREATE TABLE `__kept_changeset_items` AS SELECT * FROM `changeset_items`;--> statement-breakpoint
DELETE FROM `changeset_items`;--> statement-breakpoint
CREATE TABLE `__kept_changeset_reviews` AS SELECT * FROM `changeset_reviews`;--> statement-breakpoint
DROP TABLE `changeset_reviews`;--> statement-breakpoint
CREATE TABLE `__new_changesets` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`title` text NOT NULL,
	`status` text NOT NULL,
	`actor_kind` text NOT NULL,
	`actor_user_id` text NOT NULL,
	`actor_token_id` text,
	`actor_meta` text,
	`abandoned_at` text,
	`generation` integer DEFAULT 0 NOT NULL,
	`activated_at` text,
	`release_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`actor_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`actor_token_id`,`site_id`) REFERENCES `tokens`(`id`,`site_id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "changesets_status" CHECK("status" IN ('open', 'abandoned', 'activated')),
	CONSTRAINT "changesets_abandoned" CHECK(("status" = 'abandoned') = ("abandoned_at" IS NOT NULL)),
	CONSTRAINT "changesets_activated" CHECK(("status" = 'activated') = ("activated_at" IS NOT NULL) AND ("activated_at" IS NULL) = ("release_id" IS NULL)),
	CONSTRAINT "changesets_actor_kind" CHECK("actor_kind" IN ('token', 'user', 'oauth_client')),
	CONSTRAINT "changesets_json" CHECK("actor_meta" IS NULL OR json_valid("actor_meta"))
);--> statement-breakpoint
INSERT INTO `__new_changesets`("id", "site_id", "title", "status", "actor_kind", "actor_user_id", "actor_token_id", "actor_meta", "abandoned_at", "generation", "activated_at", "release_id", "created_at", "updated_at") SELECT "id", "site_id", "title", "status", "actor_kind", "actor_user_id", "actor_token_id", "actor_meta", "abandoned_at", "generation", NULL, NULL, "created_at", "updated_at" FROM `changesets`;--> statement-breakpoint
DROP TABLE `changesets`;--> statement-breakpoint
ALTER TABLE `__new_changesets` RENAME TO `changesets`;--> statement-breakpoint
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
END;--> statement-breakpoint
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
	CONSTRAINT "changeset_reviews_base" CHECK(("changeset_reviews"."status" = 'approved') = ("changeset_reviews"."base_activation_seq" IS NOT NULL) AND ("changeset_reviews"."base_release_id" IS NULL OR "changeset_reviews"."status" = 'approved'))
);--> statement-breakpoint
INSERT INTO `changeset_reviews`("id", "site_id", "changeset_id", "generation", "hash", "status", "requested_by", "decided_by", "decided_at", "decision", "base_release_id", "base_activation_seq", "note", "created_at", "updated_at") SELECT "id", "site_id", "changeset_id", "generation", "hash", "status", "requested_by", "decided_by", "decided_at", "decision", "base_release_id", "base_activation_seq", "note", "created_at", "updated_at" FROM `__kept_changeset_reviews`;--> statement-breakpoint
DROP TABLE `__kept_changeset_reviews`;--> statement-breakpoint
CREATE UNIQUE INDEX `changeset_reviews_pending` ON `changeset_reviews` (`site_id`,`changeset_id`) WHERE "changeset_reviews"."status" = 'pending';--> statement-breakpoint
CREATE UNIQUE INDEX `changeset_reviews_decision` ON `changeset_reviews` (`site_id`,`changeset_id`,`decision`);--> statement-breakpoint
CREATE UNIQUE INDEX `changeset_reviews_id_site` ON `changeset_reviews` (`id`,`site_id`);--> statement-breakpoint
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
END;--> statement-breakpoint
CREATE TRIGGER `changesets_abandon_reviews`
AFTER UPDATE OF `status` ON `changesets`
WHEN OLD.`status` = 'open' AND NEW.`status` = 'abandoned'
BEGIN
	UPDATE `changeset_reviews` SET `status` = 'cancelled', `updated_at` = NEW.`updated_at` WHERE `site_id` = NEW.`site_id` AND `changeset_id` = NEW.`id` AND `status` = 'pending';
END;--> statement-breakpoint
INSERT INTO `changeset_items`("id", "site_id", "changeset_id", "entry_id", "revision_id", "version", "slug", "slug_path", "parent_id", "unpublish", "created_at", "updated_at") SELECT "id", "site_id", "changeset_id", "entry_id", "revision_id", "version", "slug", "slug_path", "parent_id", "unpublish", "created_at", "updated_at" FROM `__kept_changeset_items`;--> statement-breakpoint
DROP TABLE `__kept_changeset_items`;--> statement-breakpoint
CREATE TRIGGER `changeset_items_insert_fence`
BEFORE INSERT ON `changeset_items`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = NEW.`site_id` AND `store` <> 'd1')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;--> statement-breakpoint
CREATE TRIGGER `changeset_items_delete_fence`
BEFORE DELETE ON `changeset_items`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = OLD.`site_id` AND `store` = 'moving')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;--> statement-breakpoint
CREATE TRIGGER `changeset_items_generation_insert`
AFTER INSERT ON `changeset_items`
BEGIN
	UPDATE `changesets` SET `generation` = `generation` + 1 WHERE `id` = NEW.`changeset_id` AND `site_id` = NEW.`site_id`;
END;--> statement-breakpoint
CREATE TRIGGER `changeset_items_generation_update`
AFTER UPDATE ON `changeset_items`
BEGIN
	UPDATE `changesets` SET `generation` = `generation` + 1 WHERE `id` = NEW.`changeset_id` AND `site_id` = NEW.`site_id`;
END;--> statement-breakpoint
CREATE TRIGGER `production_changes_insert_fence`
BEFORE INSERT ON `production_changes`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = NEW.`site_id` AND `store` <> 'd1')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;--> statement-breakpoint
CREATE TRIGGER `production_changes_update_fence`
BEFORE UPDATE ON `production_changes`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = NEW.`site_id` AND `store` <> 'd1')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;--> statement-breakpoint
CREATE TRIGGER `production_changes_delete_fence`
BEFORE DELETE ON `production_changes`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = OLD.`site_id` AND `store` = 'moving')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;--> statement-breakpoint
CREATE TRIGGER `releases_insert_fence`
BEFORE INSERT ON `releases`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = NEW.`site_id` AND `store` <> 'd1')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;--> statement-breakpoint
CREATE TRIGGER `releases_update_fence`
BEFORE UPDATE ON `releases`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = NEW.`site_id` AND `store` <> 'd1')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;--> statement-breakpoint
CREATE TRIGGER `releases_delete_fence`
BEFORE DELETE ON `releases`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = OLD.`site_id` AND `store` = 'moving')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;