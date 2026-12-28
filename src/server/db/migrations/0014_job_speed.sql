CREATE TABLE `job_speed` (
	`job_id` text PRIMARY KEY NOT NULL,
	`step_ms` integer NOT NULL,
	`points` text NOT NULL,
	`peak_bps` integer NOT NULL,
	`average_bps` integer NOT NULL,
	`active_ms` integer NOT NULL,
	FOREIGN KEY (`job_id`) REFERENCES `jobs`(`id`) ON UPDATE no action ON DELETE cascade
);
