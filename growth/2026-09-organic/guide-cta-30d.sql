-- Read-only aggregate CTA report. No email addresses or individual actor IDs leave the database.
SELECT
  metadata::jsonb->>'page' AS page,
  metadata::jsonb->>'cta_id' AS cta_id,
  NULLIF(metadata::jsonb->>'last_utm_source', '') AS last_utm_source,
  NULLIF(metadata::jsonb->>'last_utm_medium', '') AS last_utm_medium,
  NULLIF(metadata::jsonb->>'last_utm_campaign', '') AS last_utm_campaign,
  NULLIF(metadata::jsonb->>'last_utm_content', '') AS last_utm_content,
  COUNT(*) AS click_events,
  COUNT(DISTINCT NULLIF(metadata::jsonb->>'anonymousId', '')) AS click_actors
FROM protovid_events
WHERE event_type = 'guide_example_cta_clicked'
  AND metadata::jsonb->>'page' IN (
    '/',
    '/guides/first-export',
    '/guides/examples/client-delivery',
    '/guides/examples/saas-walkthrough',
    '/guides/examples/portfolio-case-study'
  )
  AND created_at >= CURRENT_TIMESTAMP - INTERVAL '30 days'
GROUP BY 1,2,3,4,5,6
ORDER BY page, click_events DESC, cta_id;
