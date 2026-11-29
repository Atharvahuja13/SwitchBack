import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { createFlagsmithInstance } from '@flagsmith/flagsmith';
import { initializeSwitchbackFlagsmith } from '@switchback/flagsmith-adapter';
import { sampleAudienceTraits } from '../../../src/shared/audience';
import './styles.css';

type Flags = Record<string, { enabled: boolean; value: string | number | boolean | null }>;
const flagsmith = createFlagsmithInstance();

function Workspace() {
  const [flags, setFlags] = useState<Flags | null>(null);
  const [comment, setComment] = useState('This is ready for review. @switchback-demo');
  const [result, setResult] = useState('');
  const [problem, setProblem] = useState('');
  const [loading, setLoading] = useState(true);
  const identity = new URLSearchParams(window.location.search).get('switchback_identity') ?? 'switchback-sample-collaboration';
  const environmentKey = import.meta.env.VITE_FLAGSMITH_ENVIRONMENT_KEY as string | undefined;
  const apiUrl = import.meta.env.VITE_FLAGSMITH_API_URL as string | undefined;

  useEffect(() => {
    let cancelled = false;
    async function loadFlags() {
      if (!apiUrl || !environmentKey || environmentKey.startsWith('replace-')) {
        setProblem('Connect this sample app to a real Flagsmith development environment. Copy .env.example to .env.local and add its environment key.');
        setLoading(false);
        return;
      }
      try {
        await initializeSwitchbackFlagsmith(flagsmith, { apiUrl, environmentKey, identity, traits: sampleAudienceTraits(window.location.href) });
        if (!cancelled) { setFlags(window.__SWITCHBACK_EVALUATION__?.flags ?? {}); setLoading(false); }
      } catch {
        if (!cancelled) { setProblem('Flagsmith could not be reached. Check the API URL, environment key, and local instance status.'); setLoading(false); }
      }
    }
    void loadFlags();
    return () => { cancelled = true; void flagsmith.close(0); };
  }, [apiUrl, environmentKey, identity]);

  const inlineComments = Boolean(flags?.['inline_comments']?.enabled);
  const mentionDelivery = Boolean(flags?.['mention_delivery']?.enabled);
  function postComment() {
    setResult(''); setProblem('');
    // Deliberately seeded sample defect: an inline comment with mention
    // delivery enabled reaches an incompatible notification payload shape.
    if (inlineComments && mentionDelivery) setProblem('Could not deliver the mention notification. Your comment was not posted.');
    else setResult('Comment posted · ready for the design review');
  }

  return <div className="huddle-shell">
    <aside className="huddle-sidebar"><div className="huddle-brand"><span>h</span> huddle</div><div className="workspace-label">ACME STUDIO <span>⌄</span></div><nav><a href="#home"><span>⌂</span> Home</a><a href="#inbox"><span>◉</span> Inbox <i>3</i></a><a className="active" href="#projects"><span>▦</span> Projects</a><a href="#docs"><span>▤</span> Docs</a></nav><div className="team-label">YOUR TEAMS <button>+</button></div><a className="team-link" href="#team"><span className="team-avatar av-purple">D</span> Design system</a><a className="team-link" href="#team"><span className="team-avatar av-orange">M</span> Marketing</a><div className="huddle-sidebar-bottom"><span className="avatar-small">S</span><span><b>Switchback demo</b><small>Synthetic workspace</small></span><span>···</span></div></aside>
    <main className="huddle-main"><header className="huddle-topbar"><div><span>Projects</span><b>/ Design system</b><b>/ Components</b></div><div className="avatar-stack"><span className="avatar-small av-purple">J</span><span className="avatar-small av-green">A</span><span className="avatar-small av-orange">M</span><button>Share</button></div></header>
      <div className="huddle-content"><div className="project-breadcrumb"><span>DESIGN SYSTEM</span><span>·</span><span>COMPONENTS</span><span className="sample-pill">SAMPLE APP</span></div><div className="project-title-row"><div><h1>Button component</h1><p>Final review before merging the updated interaction states.</p></div><span className="review-state"><span /> In review</span></div><div className="project-meta"><span><span className="avatar-small av-purple">J</span> Jordan Lee</span><span>Updated 18 minutes ago</span><span>4 tasks</span></div>
        <div className="review-card"><div className="review-card-head"><span className="file-icon">◈</span><div><b>button.tsx</b><small>packages/ui/src/button.tsx · updated</small></div><button>Open file ↗</button></div><div className="code-preview"><span>01</span><code><em>export function</em> Button&#40;&#123; variant = <strong>'primary'</strong> &#125;&#41; &#123;</code><span>02</span><code>  <em>return</em> &lt;button className=&quot;button button-primary&quot;&gt;</code><span>03</span><code>    &#123;children&#125;</code><span>04</span><code>  &lt;/button&gt;</code><span>05</span><code>&#125;</code></div><div className="task-check"><span className="task-checkmark">✓</span><span>All design tokens applied</span><small>Done</small></div></div>
        <section className="comments-section"><div className="comments-heading"><h2>Activity</h2><button>Newest first⌄</button></div><div className="comment"><span className="avatar-small av-orange">M</span><div className="comment-body"><div className="comment-meta"><b>Morgan Chen</b><span>·</span><time>Today at 10:42 AM</time><span className="demo-label">SYNTHETIC</span></div><p>The focus ring and hover state now match the system tokens. Added a screenshot to the review.</p><button className="reaction">✦ <span>1</span></button></div></div>
          <div className="comment-composer"><span className="avatar-small av-purple">S</span><div className="composer-main"><label htmlFor="comment-input">Write a comment</label><textarea id="comment-input" data-testid="comment-input" value={comment} onChange={(e) => setComment(e.target.value)} rows={2} />{mentionDelivery && <div className="mention-chip"><span>@</span> Mention notification enabled <b>↗</b></div>}<div className="composer-actions"><span><button aria-label="Attach file">＋</button><button aria-label="Add emoji">☺</button><button aria-label="Mention user">@</button></span><button className="post-button" data-testid="post-comment" onClick={postComment}>Post comment <span>⌘↵</span></button></div></div></div>
          <div aria-live="polite">{result && <p className="comment-result success" data-testid="comment-result" role="status">{result}</p>}{problem && loading === false && <p className={`comment-result ${flags ? 'failure' : 'setup-error'}`} data-testid={flags ? 'comment-result' : 'flagsmith-error'} role="alert">{problem}</p>}</div>
        </section>
        {loading && <div className="loading-state">Loading real Flagsmith configuration…</div>}
        <footer className="huddle-footer"><span>Huddle · Synthetic collaboration demo</span><span>{identity}</span></footer>
      </div>
    </main>
  </div>;
}

createRoot(document.getElementById('root')!).render(<Workspace />);
