ALTER TABLE `sessions` ADD `method` text DEFAULT 'unknown' NOT NULL;--> statement-breakpoint
UPDATE `sessions` SET `method` = 'passkey' WHERE `passkey`;--> statement-breakpoint
ALTER TABLE `sessions` DROP COLUMN `passkey`;