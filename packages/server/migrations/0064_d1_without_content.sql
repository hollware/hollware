CREATE TABLE IF NOT EXISTS `_hollware_moved` (`id` integer PRIMARY KEY NOT NULL);--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `_hollware_moved_check`
BEFORE INSERT ON `_hollware_moved`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `store` <> 'site')
BEGIN
	SELECT RAISE(ABORT, 'hollware: a site still keeps its content in D1, not in its SiteStore. Upgrade to Hollware 1.15.x, run hollware move-site for every site, and only then upgrade.');
END;--> statement-breakpoint
INSERT INTO `_hollware_moved` (`id`) VALUES (1);--> statement-breakpoint
DROP TABLE `_hollware_moved`;--> statement-breakpoint
DROP TABLE `entries_fts`;--> statement-breakpoint
DROP TABLE `activation_jobs`;--> statement-breakpoint
DROP TABLE `activation_receipts`;--> statement-breakpoint
DROP TABLE `assets`;--> statement-breakpoint
DROP TABLE `changeset_items`;--> statement-breakpoint
DROP TABLE `changeset_reviews`;--> statement-breakpoint
DROP TABLE `deliveries`;--> statement-breakpoint
DROP TABLE `entry_embeddings`;--> statement-breakpoint
DROP TABLE `entry_purges`;--> statement-breakpoint
DROP TABLE `production_changes`;--> statement-breakpoint
DROP TABLE `publications`;--> statement-breakpoint
DROP TABLE `redirects`;--> statement-breakpoint
DROP TABLE `releases`;--> statement-breakpoint
DROP TABLE `review_agent_runs`;--> statement-breakpoint
DROP TABLE `review_comments`;--> statement-breakpoint
DROP TABLE `review_items`;--> statement-breakpoint
DROP TABLE `revision_tags`;--> statement-breakpoint
DROP TABLE `schedules`;--> statement-breakpoint
DROP TABLE `unpublishes`;--> statement-breakpoint
DROP TABLE `uploads`;--> statement-breakpoint
DROP TABLE `changesets`;--> statement-breakpoint
DROP TABLE `outbox`;--> statement-breakpoint
DROP TABLE `reviews`;--> statement-breakpoint
DROP TABLE `revisions`;--> statement-breakpoint
DROP TABLE `entries`;--> statement-breakpoint
ALTER TABLE `sites` DROP COLUMN `content_version`;--> statement-breakpoint
ALTER TABLE `sites` DROP COLUMN `activation_seq`;--> statement-breakpoint
ALTER TABLE `sites` DROP COLUMN `release_id`;--> statement-breakpoint
ALTER TABLE `sites` DROP COLUMN `store`;