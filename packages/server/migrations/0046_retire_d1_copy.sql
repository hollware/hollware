DROP TRIGGER `revisions_no_delete`;--> statement-breakpoint
CREATE TRIGGER `revisions_no_delete`
BEFORE DELETE ON `revisions`
WHEN (NOT EXISTS (SELECT 1 FROM `entry_purges` WHERE `site_id` = OLD.`site_id` AND `entry_id` = OLD.`entry_id`)) AND NOT EXISTS (SELECT 1 FROM `sites` WHERE `id` = OLD.`site_id` AND `store` = 'site')
BEGIN
	SELECT RAISE(ABORT, 'append-only: a revision is never deleted');
END;--> statement-breakpoint
DROP TRIGGER `revision_tags_no_delete`;--> statement-breakpoint
CREATE TRIGGER `revision_tags_no_delete`
BEFORE DELETE ON `revision_tags`
WHEN (NOT EXISTS (
	SELECT 1 FROM `entry_purges` AS `p` JOIN `revisions` AS `r` ON `r`.`entry_id` = `p`.`entry_id` AND `r`.`site_id` = `p`.`site_id`
	WHERE `r`.`id` = OLD.`revision_id` AND `r`.`site_id` = OLD.`site_id`
)) AND NOT EXISTS (SELECT 1 FROM `sites` WHERE `id` = OLD.`site_id` AND `store` = 'site')
BEGIN
	SELECT RAISE(ABORT, 'append-only: a revision tag is never deleted');
END;--> statement-breakpoint
DROP TRIGGER `publications_no_delete`;--> statement-breakpoint
CREATE TRIGGER `publications_no_delete`
BEFORE DELETE ON `publications`
WHEN (NOT EXISTS (SELECT 1 FROM `entry_purges` WHERE `site_id` = OLD.`site_id` AND `entry_id` = OLD.`entry_id`)) AND NOT EXISTS (SELECT 1 FROM `sites` WHERE `id` = OLD.`site_id` AND `store` = 'site')
BEGIN
	SELECT RAISE(ABORT, 'append-only: a publication is never deleted');
END;--> statement-breakpoint
DROP TRIGGER `entry_purges_no_delete`;--> statement-breakpoint
CREATE TRIGGER `entry_purges_no_delete`
BEFORE DELETE ON `entry_purges`
WHEN NOT EXISTS (SELECT 1 FROM `sites` WHERE `id` = OLD.`site_id` AND `store` = 'site')
BEGIN
	SELECT RAISE(ABORT, 'append-only: the record of a purge is never deleted');
END;--> statement-breakpoint
DROP TRIGGER `assets_no_delete`;--> statement-breakpoint
CREATE TRIGGER `assets_no_delete`
BEFORE DELETE ON `assets`
WHEN NOT EXISTS (SELECT 1 FROM `sites` WHERE `id` = OLD.`site_id` AND `store` = 'site')
BEGIN
	SELECT RAISE(ABORT, 'append-only: an asset is never deleted, since a revision may name it');
END;--> statement-breakpoint
DROP TRIGGER `assets_delete_fence`;--> statement-breakpoint
CREATE TRIGGER `assets_delete_fence`
BEFORE DELETE ON `assets`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = OLD.`site_id` AND `store` = 'moving')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;--> statement-breakpoint
DROP TRIGGER `deliveries_delete_fence`;--> statement-breakpoint
CREATE TRIGGER `deliveries_delete_fence`
BEFORE DELETE ON `deliveries`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = OLD.`site_id` AND `store` = 'moving')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;--> statement-breakpoint
DROP TRIGGER `entries_delete_fence`;--> statement-breakpoint
CREATE TRIGGER `entries_delete_fence`
BEFORE DELETE ON `entries`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = OLD.`site_id` AND `store` = 'moving')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;--> statement-breakpoint
DROP TRIGGER `entry_embeddings_delete_fence`;--> statement-breakpoint
CREATE TRIGGER `entry_embeddings_delete_fence`
BEFORE DELETE ON `entry_embeddings`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = OLD.`site_id` AND `store` = 'moving')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;--> statement-breakpoint
DROP TRIGGER `entry_purges_delete_fence`;--> statement-breakpoint
CREATE TRIGGER `entry_purges_delete_fence`
BEFORE DELETE ON `entry_purges`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = OLD.`site_id` AND `store` = 'moving')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;--> statement-breakpoint
DROP TRIGGER `outbox_delete_fence`;--> statement-breakpoint
CREATE TRIGGER `outbox_delete_fence`
BEFORE DELETE ON `outbox`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = OLD.`site_id` AND `store` = 'moving')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;--> statement-breakpoint
DROP TRIGGER `publications_delete_fence`;--> statement-breakpoint
CREATE TRIGGER `publications_delete_fence`
BEFORE DELETE ON `publications`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = OLD.`site_id` AND `store` = 'moving')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;--> statement-breakpoint
DROP TRIGGER `redirects_delete_fence`;--> statement-breakpoint
CREATE TRIGGER `redirects_delete_fence`
BEFORE DELETE ON `redirects`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = OLD.`site_id` AND `store` = 'moving')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;--> statement-breakpoint
DROP TRIGGER `review_agent_runs_delete_fence`;--> statement-breakpoint
CREATE TRIGGER `review_agent_runs_delete_fence`
BEFORE DELETE ON `review_agent_runs`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = OLD.`site_id` AND `store` = 'moving')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;--> statement-breakpoint
DROP TRIGGER `review_comments_delete_fence`;--> statement-breakpoint
CREATE TRIGGER `review_comments_delete_fence`
BEFORE DELETE ON `review_comments`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = OLD.`site_id` AND `store` = 'moving')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;--> statement-breakpoint
DROP TRIGGER `review_items_delete_fence`;--> statement-breakpoint
CREATE TRIGGER `review_items_delete_fence`
BEFORE DELETE ON `review_items`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = OLD.`site_id` AND `store` = 'moving')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;--> statement-breakpoint
DROP TRIGGER `reviews_delete_fence`;--> statement-breakpoint
CREATE TRIGGER `reviews_delete_fence`
BEFORE DELETE ON `reviews`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = OLD.`site_id` AND `store` = 'moving')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;--> statement-breakpoint
DROP TRIGGER `revision_tags_delete_fence`;--> statement-breakpoint
CREATE TRIGGER `revision_tags_delete_fence`
BEFORE DELETE ON `revision_tags`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = OLD.`site_id` AND `store` = 'moving')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;--> statement-breakpoint
DROP TRIGGER `revisions_delete_fence`;--> statement-breakpoint
CREATE TRIGGER `revisions_delete_fence`
BEFORE DELETE ON `revisions`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = OLD.`site_id` AND `store` = 'moving')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;--> statement-breakpoint
DROP TRIGGER `schedules_delete_fence`;--> statement-breakpoint
CREATE TRIGGER `schedules_delete_fence`
BEFORE DELETE ON `schedules`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = OLD.`site_id` AND `store` = 'moving')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;--> statement-breakpoint
DROP TRIGGER `unpublishes_delete_fence`;--> statement-breakpoint
CREATE TRIGGER `unpublishes_delete_fence`
BEFORE DELETE ON `unpublishes`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = OLD.`site_id` AND `store` = 'moving')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;--> statement-breakpoint
DROP TRIGGER `uploads_delete_fence`;--> statement-breakpoint
CREATE TRIGGER `uploads_delete_fence`
BEFORE DELETE ON `uploads`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = OLD.`site_id` AND `store` = 'moving')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;
