-- Read-only aggregate report. No email addresses or individual actor IDs leave the database.
-- One row per guide and first/last-touch UTM tuple for the trailing 30 days.
WITH guide_events AS (
  SELECT
    metadata::jsonb->>'page' AS page,
    'page_view' AS event_kind,
    NULLIF(metadata::jsonb->>'anonymousId', '') AS actor_id,
    NULLIF(metadata::jsonb->>'first_utm_source', '') AS first_utm_source,
    NULLIF(metadata::jsonb->>'first_utm_medium', '') AS first_utm_medium,
    NULLIF(metadata::jsonb->>'first_utm_campaign', '') AS first_utm_campaign,
    NULLIF(metadata::jsonb->>'first_utm_content', '') AS first_utm_content,
    NULLIF(metadata::jsonb->>'last_utm_source', '') AS last_utm_source,
    NULLIF(metadata::jsonb->>'last_utm_medium', '') AS last_utm_medium,
    NULLIF(metadata::jsonb->>'last_utm_campaign', '') AS last_utm_campaign,
    NULLIF(metadata::jsonb->>'last_utm_content', '') AS last_utm_content,
    NULL::text AS cta_id
  FROM protovid_events
  WHERE event_type = 'web_page_viewed'
    AND metadata::jsonb->>'page' IN (
      '/guides/examples/client-delivery',
      '/guides/examples/saas-walkthrough',
      '/guides/examples/portfolio-case-study'
    )
    AND created_at >= CURRENT_TIMESTAMP - INTERVAL '30 days'

  UNION ALL

  SELECT
    metadata::jsonb->>'page',
    'cta_click',
    NULLIF(metadata::jsonb->>'anonymousId', ''),
    NULLIF(metadata::jsonb->>'first_utm_source', ''),
    NULLIF(metadata::jsonb->>'first_utm_medium', ''),
    NULLIF(metadata::jsonb->>'first_utm_campaign', ''),
    NULLIF(metadata::jsonb->>'first_utm_content', ''),
    NULLIF(metadata::jsonb->>'last_utm_source', ''),
    NULLIF(metadata::jsonb->>'last_utm_medium', ''),
    NULLIF(metadata::jsonb->>'last_utm_campaign', ''),
    NULLIF(metadata::jsonb->>'last_utm_content', ''),
    NULLIF(metadata::jsonb->>'cta_id', '')
  FROM protovid_events
  WHERE event_type = 'guide_example_cta_clicked'
    AND metadata::jsonb->>'page' IN (
      '/guides/examples/client-delivery',
      '/guides/examples/saas-walkthrough',
      '/guides/examples/portfolio-case-study'
    )
    AND created_at >= CURRENT_TIMESTAMP - INTERVAL '30 days'

  UNION ALL

  SELECT
    CASE metadata::jsonb->>'source'
      WHEN 'guide_client_delivery_example' THEN '/guides/examples/client-delivery'
      WHEN 'guide_saas_walkthrough_example' THEN '/guides/examples/saas-walkthrough'
      WHEN 'guide_portfolio_case_study_example' THEN '/guides/examples/portfolio-case-study'
    END,
    'figma_install_click',
    NULLIF(metadata::jsonb->>'anonymousId', ''),
    NULLIF(metadata::jsonb->>'first_utm_source', ''),
    NULLIF(metadata::jsonb->>'first_utm_medium', ''),
    NULLIF(metadata::jsonb->>'first_utm_campaign', ''),
    NULLIF(metadata::jsonb->>'first_utm_content', ''),
    NULLIF(metadata::jsonb->>'utm_source', ''),
    NULLIF(metadata::jsonb->>'utm_medium', ''),
    NULLIF(metadata::jsonb->>'utm_campaign', ''),
    NULLIF(metadata::jsonb->>'utm_content', ''),
    NULL::text
  FROM protovid_events
  WHERE event_type = 'viral_growth_action'
    AND metadata::jsonb->>'action' = 'figma_install_clicked'
    AND metadata::jsonb->>'source' IN (
      'guide_client_delivery_example',
      'guide_saas_walkthrough_example',
      'guide_portfolio_case_study_example'
    )
    AND created_at >= CURRENT_TIMESTAMP - INTERVAL '30 days'
)
SELECT
  page,
  first_utm_source,
  first_utm_medium,
  first_utm_campaign,
  first_utm_content,
  last_utm_source,
  last_utm_medium,
  last_utm_campaign,
  last_utm_content,
  COUNT(*) FILTER (WHERE event_kind = 'page_view') AS page_view_events,
  COUNT(DISTINCT actor_id) FILTER (WHERE event_kind = 'page_view') AS page_view_actors,
  COUNT(*) FILTER (WHERE event_kind = 'cta_click') AS cta_click_events,
  COUNT(DISTINCT actor_id) FILTER (WHERE event_kind = 'cta_click') AS cta_click_actors,
  COUNT(*) FILTER (WHERE event_kind = 'figma_install_click') AS figma_install_click_events,
  COUNT(DISTINCT actor_id) FILTER (WHERE event_kind = 'figma_install_click') AS figma_install_click_actors
FROM guide_events
WHERE page IS NOT NULL
GROUP BY 1,2,3,4,5,6,7,8,9
ORDER BY page, last_utm_source NULLS FIRST, last_utm_campaign NULLS FIRST, last_utm_content NULLS FIRST;
