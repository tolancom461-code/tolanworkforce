ALTER TABLE `users`
  ADD COLUMN IF NOT EXISTS `call_summary_from` VARCHAR(5) NULL,
  ADD COLUMN IF NOT EXISTS `call_summary_to` VARCHAR(5) NULL;

-- One-time transition from the original account-specific evening filter.
UPDATE `users`
SET call_summary_from = '10:00', call_summary_to = '04:40'
WHERE id = 1260001 AND role = 'supervisor_tolan'
  AND call_summary_from IS NULL AND call_summary_to IS NULL;
