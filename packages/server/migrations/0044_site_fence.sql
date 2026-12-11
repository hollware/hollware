CREATE TRIGGER `entries_insert_fence`
BEFORE INSERT ON `entries`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = NEW.`site_id` AND `store` <> 'd1')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;
--> statement-breakpoint
CREATE TRIGGER `entries_update_fence`
BEFORE UPDATE ON `entries`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = NEW.`site_id` AND `store` <> 'd1')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;
--> statement-breakpoint
CREATE TRIGGER `entries_delete_fence`
BEFORE DELETE ON `entries`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = OLD.`site_id` AND `store` <> 'd1')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;
--> statement-breakpoint
CREATE TRIGGER `revisions_insert_fence`
BEFORE INSERT ON `revisions`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = NEW.`site_id` AND `store` <> 'd1')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;
--> statement-breakpoint
CREATE TRIGGER `revisions_update_fence`
BEFORE UPDATE ON `revisions`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = NEW.`site_id` AND `store` <> 'd1')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;
--> statement-breakpoint
CREATE TRIGGER `revisions_delete_fence`
BEFORE DELETE ON `revisions`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = OLD.`site_id` AND `store` <> 'd1')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;
--> statement-breakpoint
CREATE TRIGGER `revision_tags_insert_fence`
BEFORE INSERT ON `revision_tags`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = NEW.`site_id` AND `store` <> 'd1')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;
--> statement-breakpoint
CREATE TRIGGER `revision_tags_update_fence`
BEFORE UPDATE ON `revision_tags`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = NEW.`site_id` AND `store` <> 'd1')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;
--> statement-breakpoint
CREATE TRIGGER `revision_tags_delete_fence`
BEFORE DELETE ON `revision_tags`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = OLD.`site_id` AND `store` <> 'd1')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;
--> statement-breakpoint
CREATE TRIGGER `publications_insert_fence`
BEFORE INSERT ON `publications`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = NEW.`site_id` AND `store` <> 'd1')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;
--> statement-breakpoint
CREATE TRIGGER `publications_update_fence`
BEFORE UPDATE ON `publications`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = NEW.`site_id` AND `store` <> 'd1')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;
--> statement-breakpoint
CREATE TRIGGER `publications_delete_fence`
BEFORE DELETE ON `publications`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = OLD.`site_id` AND `store` <> 'd1')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;
--> statement-breakpoint
CREATE TRIGGER `schedules_insert_fence`
BEFORE INSERT ON `schedules`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = NEW.`site_id` AND `store` <> 'd1')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;
--> statement-breakpoint
CREATE TRIGGER `schedules_update_fence`
BEFORE UPDATE ON `schedules`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = NEW.`site_id` AND `store` <> 'd1')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;
--> statement-breakpoint
CREATE TRIGGER `schedules_delete_fence`
BEFORE DELETE ON `schedules`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = OLD.`site_id` AND `store` <> 'd1')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;
--> statement-breakpoint
CREATE TRIGGER `unpublishes_insert_fence`
BEFORE INSERT ON `unpublishes`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = NEW.`site_id` AND `store` <> 'd1')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;
--> statement-breakpoint
CREATE TRIGGER `unpublishes_update_fence`
BEFORE UPDATE ON `unpublishes`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = NEW.`site_id` AND `store` <> 'd1')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;
--> statement-breakpoint
CREATE TRIGGER `unpublishes_delete_fence`
BEFORE DELETE ON `unpublishes`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = OLD.`site_id` AND `store` <> 'd1')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;
--> statement-breakpoint
CREATE TRIGGER `redirects_insert_fence`
BEFORE INSERT ON `redirects`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = NEW.`site_id` AND `store` <> 'd1')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;
--> statement-breakpoint
CREATE TRIGGER `redirects_update_fence`
BEFORE UPDATE ON `redirects`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = NEW.`site_id` AND `store` <> 'd1')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;
--> statement-breakpoint
CREATE TRIGGER `redirects_delete_fence`
BEFORE DELETE ON `redirects`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = OLD.`site_id` AND `store` <> 'd1')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;
--> statement-breakpoint
CREATE TRIGGER `entry_purges_insert_fence`
BEFORE INSERT ON `entry_purges`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = NEW.`site_id` AND `store` <> 'd1')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;
--> statement-breakpoint
CREATE TRIGGER `entry_purges_update_fence`
BEFORE UPDATE ON `entry_purges`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = NEW.`site_id` AND `store` <> 'd1')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;
--> statement-breakpoint
CREATE TRIGGER `entry_purges_delete_fence`
BEFORE DELETE ON `entry_purges`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = OLD.`site_id` AND `store` <> 'd1')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;
--> statement-breakpoint
CREATE TRIGGER `outbox_insert_fence`
BEFORE INSERT ON `outbox`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = NEW.`site_id` AND `store` <> 'd1')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;
--> statement-breakpoint
CREATE TRIGGER `outbox_update_fence`
BEFORE UPDATE ON `outbox`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = NEW.`site_id` AND `store` <> 'd1')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;
--> statement-breakpoint
CREATE TRIGGER `outbox_delete_fence`
BEFORE DELETE ON `outbox`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = OLD.`site_id` AND `store` <> 'd1')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;
--> statement-breakpoint
CREATE TRIGGER `deliveries_insert_fence`
BEFORE INSERT ON `deliveries`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = NEW.`site_id` AND `store` <> 'd1')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;
--> statement-breakpoint
CREATE TRIGGER `deliveries_update_fence`
BEFORE UPDATE ON `deliveries`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = NEW.`site_id` AND `store` <> 'd1')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;
--> statement-breakpoint
CREATE TRIGGER `deliveries_delete_fence`
BEFORE DELETE ON `deliveries`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = OLD.`site_id` AND `store` <> 'd1')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;
--> statement-breakpoint
CREATE TRIGGER `reviews_insert_fence`
BEFORE INSERT ON `reviews`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = NEW.`site_id` AND `store` <> 'd1')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;
--> statement-breakpoint
CREATE TRIGGER `reviews_update_fence`
BEFORE UPDATE ON `reviews`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = NEW.`site_id` AND `store` <> 'd1')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;
--> statement-breakpoint
CREATE TRIGGER `reviews_delete_fence`
BEFORE DELETE ON `reviews`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = OLD.`site_id` AND `store` <> 'd1')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;
--> statement-breakpoint
CREATE TRIGGER `review_items_insert_fence`
BEFORE INSERT ON `review_items`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = NEW.`site_id` AND `store` <> 'd1')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;
--> statement-breakpoint
CREATE TRIGGER `review_items_update_fence`
BEFORE UPDATE ON `review_items`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = NEW.`site_id` AND `store` <> 'd1')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;
--> statement-breakpoint
CREATE TRIGGER `review_items_delete_fence`
BEFORE DELETE ON `review_items`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = OLD.`site_id` AND `store` <> 'd1')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;
--> statement-breakpoint
CREATE TRIGGER `review_comments_insert_fence`
BEFORE INSERT ON `review_comments`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = NEW.`site_id` AND `store` <> 'd1')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;
--> statement-breakpoint
CREATE TRIGGER `review_comments_update_fence`
BEFORE UPDATE ON `review_comments`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = NEW.`site_id` AND `store` <> 'd1')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;
--> statement-breakpoint
CREATE TRIGGER `review_comments_delete_fence`
BEFORE DELETE ON `review_comments`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = OLD.`site_id` AND `store` <> 'd1')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;
--> statement-breakpoint
CREATE TRIGGER `review_agent_runs_insert_fence`
BEFORE INSERT ON `review_agent_runs`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = NEW.`site_id` AND `store` <> 'd1')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;
--> statement-breakpoint
CREATE TRIGGER `review_agent_runs_update_fence`
BEFORE UPDATE ON `review_agent_runs`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = NEW.`site_id` AND `store` <> 'd1')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;
--> statement-breakpoint
CREATE TRIGGER `review_agent_runs_delete_fence`
BEFORE DELETE ON `review_agent_runs`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = OLD.`site_id` AND `store` <> 'd1')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;
--> statement-breakpoint
CREATE TRIGGER `entry_embeddings_insert_fence`
BEFORE INSERT ON `entry_embeddings`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = NEW.`site_id` AND `store` <> 'd1')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;
--> statement-breakpoint
CREATE TRIGGER `entry_embeddings_update_fence`
BEFORE UPDATE ON `entry_embeddings`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = NEW.`site_id` AND `store` <> 'd1')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;
--> statement-breakpoint
CREATE TRIGGER `entry_embeddings_delete_fence`
BEFORE DELETE ON `entry_embeddings`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = OLD.`site_id` AND `store` <> 'd1')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;
--> statement-breakpoint
CREATE TRIGGER `assets_insert_fence`
BEFORE INSERT ON `assets`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = NEW.`site_id` AND `store` <> 'd1')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;
--> statement-breakpoint
CREATE TRIGGER `assets_update_fence`
BEFORE UPDATE ON `assets`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = NEW.`site_id` AND `store` <> 'd1')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;
--> statement-breakpoint
CREATE TRIGGER `assets_delete_fence`
BEFORE DELETE ON `assets`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = OLD.`site_id` AND `store` <> 'd1')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;
--> statement-breakpoint
CREATE TRIGGER `uploads_insert_fence`
BEFORE INSERT ON `uploads`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = NEW.`site_id` AND `store` <> 'd1')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;
--> statement-breakpoint
CREATE TRIGGER `uploads_update_fence`
BEFORE UPDATE ON `uploads`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = NEW.`site_id` AND `store` <> 'd1')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;
--> statement-breakpoint
CREATE TRIGGER `uploads_delete_fence`
BEFORE DELETE ON `uploads`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = OLD.`site_id` AND `store` <> 'd1')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;
--> statement-breakpoint
CREATE TRIGGER `anonymizations_insert_fence`
BEFORE INSERT ON `anonymizations`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = NEW.`site_id` AND `store` <> 'd1')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;
--> statement-breakpoint
CREATE TRIGGER `anonymizations_update_fence`
BEFORE UPDATE ON `anonymizations`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = NEW.`site_id` AND `store` <> 'd1')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;
--> statement-breakpoint
CREATE TRIGGER `anonymizations_delete_fence`
BEFORE DELETE ON `anonymizations`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = OLD.`site_id` AND `store` <> 'd1')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;
