ALTER TABLE `job_torrent` ADD `trackers` text;--> statement-breakpoint
ALTER TABLE `job_torrent` ADD `upload_speed` text;--> statement-breakpoint
ALTER TABLE `jobs` ADD `uploaded_bytes` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `jobs` ADD `uploading` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `settings` ADD `upload_ratio` real;--> statement-breakpoint
ALTER TABLE `settings` ADD `upload_speed_limit` integer;--> statement-breakpoint
ALTER TABLE `settings` ADD `most_peers` integer DEFAULT 55 NOT NULL;