import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import MarketingChrome, { figmaInstallHref } from '../../../_marketing/Chrome';
import examples from '../examples.json';

const SITE_URL = 'https://protovid.dasgroupllc.com';
const audience: Record<string, string> = {
  'client-delivery': 'For client delivery',
  'saas-walkthrough': 'For product demos',
  'portfolio-case-study': 'For portfolio case studies',
};

export function generateStaticParams() {
  return examples.map(({ slug }) => ({ slug }));
}

export async function generateMetadata(
  { params }: { params: Promise<{ slug: string }> },
): Promise<Metadata> {
  const { slug } = await params;
  const item = examples.find((example) => example.slug === slug);
  if (!item) return { title: 'ProtoVid example guide' };
  const url = `${SITE_URL}/guides/examples/${slug}`;
  return {
    title: `${item.title} — ProtoVid example`,
    description: `${item.outcome} Recreate the three-screen Figma flow and export a video proof with ProtoVid.`,
    keywords: ['Figma prototype', 'Figma to MP4', 'prototype walkthrough', item.project],
    alternates: { canonical: url },
    openGraph: { title: item.title, description: item.outcome, url, siteName: 'ProtoVid', type: 'article' },
  };
}

export default async function ExamplePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const item = examples.find((example) => example.slug === slug);
  if (!item) notFound();

  const source = `guide_${slug.replaceAll('-', '_')}`;
  const installHref = figmaInstallHref(`${source}_example`);
  const related = examples.filter((example) => example.slug !== slug);

  return (
    <MarketingChrome installSource={source}>
      <main className="doc-main example-guide">
        <div className="container doc-narrow">
          <a className="example-guide-back" href="/guides/first-export" data-growth-cta={`example-back-${slug}`}>
            ← First-export guide
          </a>
          <p className="doc-eyebrow">{audience[slug]}</p>
          <h1 className="doc-title">{item.title}</h1>
          <p className="doc-lead">{item.outcome} Build the three editable screens below, connect the route, then export a free proof you can review before sharing.</p>

          <div className="example-project-note">
            <span>Worked example</span>
            <strong>{item.project}</strong>
            <p>{item.honesty}</p>
          </div>

          <section className="example-storyboard" aria-labelledby="storyboard-heading">
            <div className="example-section-heading">
              <p className="doc-eyebrow">The walkthrough</p>
              <h2 id="storyboard-heading">Three screens. One clear change.</h2>
              <p>Keep the flow focused so a viewer can follow the decision from start to finish.</p>
            </div>
            <div className="example-frame-flow">
              {item.frames.map((frame, index) => (
                <div className="example-frame-step" key={frame.name}>
                  <article className="example-frame-card">
                    <span className="example-frame-number">{String(index + 1).padStart(2, '0')}</span>
                    <p className="example-frame-name">{frame.name}</p>
                    <h3>{frame.title}</h3>
                    <p className="example-frame-body">{frame.body}</p>
                    <span className="example-frame-button">{frame.button}</span>
                  </article>
                  {index < item.frames.length - 1 && <span className="example-flow-arrow" aria-hidden="true">→</span>}
                </div>
              ))}
            </div>
          </section>

          <section className="example-build" aria-labelledby="build-heading">
            <div className="example-section-heading">
              <p className="doc-eyebrow">Build it in Figma</p>
              <h2 id="build-heading">Create the screens and export</h2>
            </div>
            <ol className="example-instructions">
              <li><strong>Create the frames.</strong> Make three 1280 × 720 frames on the same page. Place them at x=0, 1400, and 2800 so the flow reads left to right.</li>
              <li><strong>Add the screen copy.</strong> Use the titles, details, and button labels above. Keep repeated information in the same place so the change is easy to see.</li>
              <li><strong>Choose the route.</strong> Open ProtoVid on this page. If the frames are unlinked and the page has no other prototype connections, select these three frames and choose “Connect 3 selected frames” to link them left to right. Otherwise, connect them in Figma’s Prototype tab. You can change the order afterward.</li>
              <li><strong>Check the result.</strong> Confirm the order in ProtoVid, export MP4 at 720p, and play the downloaded file through before sharing.</li>
            </ol>
            <p className="example-allowance-note">The free plan includes one watermarked 720p export per month. Creating the frames does not use an export; exporting does.</p>
          </section>

          <section className="example-use-note" aria-labelledby="use-heading">
            <h2 id="use-heading">Use the clip in your work</h2>
            <p>{item.usage}</p>
            <p>These screens are a fictional design exercise and construction instructions, not a downloadable Figma file or a claim about a real product.</p>
          </section>

          <section className="doc-cta example-primary-cta">
            <h2>Make this walkthrough in ProtoVid</h2>
            <p>Create the editable example from the plugin’s empty state, or use the instructions above with your own frames. Your current Figma page stays untouched when ProtoVid creates its example on a new page.</p>
            <a href={installHref} className="btn btn-primary btn-large" data-growth-cta={`example-install-${slug}`}>
              Open ProtoVid in Figma
            </a>
            <p className="example-cta-secondary">Need a clean final file? <a href="/pricing" data-growth-cta={`example-pricing-${slug}`}>See current plans and billing terms</a>.</p>
          </section>

          <nav className="example-related" aria-label="More walkthrough examples">
            <h2>Explore another example</h2>
            <div className="example-related-grid">
              {related.map((example) => (
                <a key={example.slug} href={`/guides/examples/${example.slug}`} data-growth-cta={`related-example-${example.slug}`}>
                  <span>{audience[example.slug]}</span>
                  <strong>{example.title}</strong>
                  <span className="example-related-link">Read the guide →</span>
                </a>
              ))}
            </div>
          </nav>
        </div>
      </main>
    </MarketingChrome>
  );
}
