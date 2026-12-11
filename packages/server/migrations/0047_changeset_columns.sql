DROP INDEX `entries_slug`;--> statement-breakpoint
DROP INDEX `entries_translation`;--> statement-breakpoint
ALTER TABLE `entries` ADD `changeset_id` text;--> statement-breakpoint
CREATE UNIQUE INDEX `entries_slug` ON `entries` (`site_id`,`collection`,`locale`,`slug`) WHERE "entries"."changeset_id" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `entries_translation` ON `entries` (`site_id`,`collection`,`translation_group`,`locale`) WHERE "entries"."changeset_id" IS NULL;--> statement-breakpoint
ALTER TABLE `revisions` ADD `changeset_id` text;;--> statement-breakpoint
DROP TRIGGER `revisions_immutable`;--> statement-breakpoint
CREATE TRIGGER `revisions_immutable`
BEFORE UPDATE OF `id`, `site_id`, `entry_id`, `markdown`, `verdict`, `actor_kind`, `actor_user_id`, `actor_token_id`, `actor_meta`, `changeset_id`, `created_at` ON `revisions`
WHEN NOT (
	EXISTS (SELECT 1 FROM `anonymizations` WHERE `site_id` = OLD.`site_id` AND `user_id` = OLD.`actor_user_id`)
	AND NEW.`actor_user_id` = 'usr_00000000000000000000000000' AND NEW.`actor_token_id` IS NULL AND NEW.`actor_meta` IS NULL
	AND NEW.`id` IS OLD.`id` AND NEW.`site_id` IS OLD.`site_id` AND NEW.`entry_id` IS OLD.`entry_id` AND NEW.`markdown` IS OLD.`markdown` AND NEW.`verdict` IS OLD.`verdict` AND NEW.`actor_kind` IS OLD.`actor_kind` AND NEW.`changeset_id` IS OLD.`changeset_id` AND NEW.`created_at` IS OLD.`created_at`
)
BEGIN
	SELECT RAISE(ABORT, 'append-only: only the derived columns of a revision change');
END;
