ALTER TABLE `releases` ADD `base_seq` integer;--> statement-breakpoint
ALTER TABLE `releases` ADD `target_id` text;--> statement-breakpoint
ALTER TABLE `releases` ADD `key` text;--> statement-breakpoint
CREATE UNIQUE INDEX `releases_key` ON `releases` (`site_id`,`key`);--> statement-breakpoint
DROP TRIGGER `releases_immutable`;--> statement-breakpoint
CREATE TRIGGER `releases_immutable`
BEFORE UPDATE ON `releases`
WHEN NOT (
	EXISTS (SELECT 1 FROM `anonymizations` WHERE `site_id` = OLD.`site_id` AND `user_id` = OLD.`created_by`)
	AND NEW.`created_by` = 'usr_00000000000000000000000000'
	AND NEW.`id` IS OLD.`id` AND NEW.`site_id` IS OLD.`site_id` AND NEW.`seq` IS OLD.`seq` AND NEW.`previous_id` IS OLD.`previous_id` AND NEW.`kind` IS OLD.`kind` AND NEW.`changeset_id` IS OLD.`changeset_id` AND NEW.`review_id` IS OLD.`review_id` AND NEW.`generation` IS OLD.`generation` AND NEW.`hash` IS OLD.`hash` AND NEW.`created_at` IS OLD.`created_at` AND NEW.`updated_at` IS OLD.`updated_at` AND NEW.`base_seq` IS OLD.`base_seq` AND NEW.`target_id` IS OLD.`target_id` AND NEW.`key` IS OLD.`key`
)
BEGIN
	SELECT RAISE(ABORT, 'append-only: a release is never changed');
END;
