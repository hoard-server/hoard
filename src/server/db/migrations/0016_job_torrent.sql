CREATE TABLE `job_torrent` (
	`job_id` text PRIMARY KEY NOT NULL,
	`info_hash` text NOT NULL,
	`metainfo` blob,
	`chosen` text,
	FOREIGN KEY (`job_id`) REFERENCES `jobs`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `job_torrent_hash` ON `job_torrent` (`info_hash`);