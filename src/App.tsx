import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity, AlertCircle, ArrowRight, Beaker, Check, CheckCircle2,
  CircleHelp, Code2, Compass, Database, ExternalLink, GitBranch, History,
  Download, Home, Layers3, LoaderCircle, LockKeyhole, Plus, Radio,
  RefreshCw, Search, ShieldCheck, Trash2, X, HardDrive, Play, PlugZap,
} from 'lucide-react';
import type { ConnectionSummary, Experiment, Journey, JourneyStep, PlaygroundReadiness, ToolingAudit, WorkspaceStatus } from './shared/contracts.js';
import { api, type Job, type RecordingStatus } from './api.js';
import { sampleAudienceTraits } from './shared/audience.js';

type Page = 'overview' | 'journeys' | 'investigations' | 'release' | 'settings' | 'connect';
const SANDBOX_CONFIRMATION = 'I authorize temporary changes to this isolated environment';

function useModalAccessibility(onClose: () => void, active = true, busy = false) {
  const current = useRef({ onClose, busy });
  current.current = { onClose, busy };
  useEffect(() => {
    if (!active) return;
    const previous = document.activeElement as HTMLElement | null;
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    if (!dialog) return;
    const controls = () => [...dialog.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), a[href], [tabindex="0"]')].filter((element) => element.getClientRects().length);
    const frame = requestAnimationFrame(() => (dialog.querySelector<HTMLElement>('input') ?? controls()[0])?.focus());
    const keydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        if (!current.current.busy) current.current.onClose();
      }
      if (event.key !== 'Tab') return;
      const items = controls();
      const first = items[0]; const last = items.at(-1);
      if (!dialog.contains(document.activeElement) || (!event.shiftKey && document.activeElement === last)) {
        event.preventDefault(); first?.focus();
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault(); last?.focus();
      }
    };
    document.addEventListener('keydown', keydown);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('keydown', keydown);
      if (previous?.isConnected) previous.focus();
    };
  }, [active]);
}
const playgroundGuideStorageKey = 'switchback.playground-guide';
const savedGuideVisibility = (): boolean => {
  if (typeof window === 'undefined') return false;
  try { return window.localStorage.getItem(playgroundGuideStorageKey) === 'open'; }
  catch { return false; }
};
const isApplicationPath = (): boolean => window.location.pathname === '/workspace' || window.location.pathname === '/quickconnect' || window.location.pathname.startsWith('/examples');
const formatBytes = (bytes: number): string => bytes < 1024 * 1024
  ? `${Math.round(bytes / 1024)} KB`
  : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
const dockerComposeLabel = (playground: PlaygroundReadiness | null): string => {
  if (playground?.flagsmithReachable) return 'Native service active · Docker is optional';
  if (!playground) return 'Checking local runtime…';
  const engine = playground.dockerDaemonRunning
    ? 'engine running'
    : playground.dockerDaemonCheck === 'no-local-socket' ? 'no local engine socket' : 'engine not responding';
  if (playground.dockerComposeAvailable) {
    const probe = playground.dockerComposeCheck === 'timed-out'
      ? ' · version probe timed out'
      : playground.dockerComposeCheck === 'check-failed' ? ' · version check failed' : '';
    return `Installed${playground.dockerComposeVersion ? ` · ${playground.dockerComposeVersion}` : ''}${probe} · ${engine}`;
  }
  if (playground.dockerComposeCheck === 'timed-out') return 'Availability check timed out; installation unverified';
  if (playground.dockerComposeCheck === 'check-failed') return 'Could not verify installation';
  return 'Not found in Switchback runtime';
};
const pageFromPath = (): Page => {
  if (window.location.pathname === '/quickconnect') return 'connect';
  if (window.location.pathname === '/workspace') {
    const view = new URLSearchParams(window.location.search).get('view');
    if (view === 'journeys' || view === 'investigations' || view === 'release' || view === 'settings') return view;
  }
  return 'overview';
};

function useWorkspace() {
  const [status, setStatus] = useState<WorkspaceStatus | null>(null);
  const [journeys, setJourneys] = useState<Journey[]>([]);
  const [experiments, setExperiments] = useState<Experiment[]>([]);
  const [error, setError] = useState<string | null>(null);
  const refresh = useCallback(async () => {
    try {
      const [nextStatus, nextJourneys, nextExperiments] = await Promise.all([api.status(), api.journeys(), api.experiments()]);
      setStatus(nextStatus);
      setJourneys(nextJourneys.journeys);
      setExperiments(nextExperiments.experiments);
      setError(null);
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not load the local workspace.'); }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);
  return { status, journeys, experiments, error, refresh, setJourneys, setExperiments };
}

function Brand({ compact = false }: { compact?: boolean }) {
  return <div className={`brand ${compact ? 'brand-compact' : ''}`}><span className="brand-mark"><span>↗</span><span>↙</span></span>{!compact && <span className="brand-name">switchback<span className="brand-dot">.</span></span>}</div>;
}

function Landing({ onPlayground, onConnect, hosted = false }: { onPlayground: () => void; onConnect: () => void; hosted?: boolean }) {
  const [activeStory, setActiveStory] = useState(0);
  const storySteps = useRef<Array<HTMLElement | null>>([]);
  const chapters = [
    { eyebrow: 'The same checkout', title: 'One checkout. One shared code path.', body: 'Feature flags change what the application does without changing its code. These captures use the same Northfield checkout, recorded click, and synthetic identity.' },
    { eyebrow: 'Change two switches', title: 'Keep the journey. Change two flags.', body: 'New checkout stayed On. The candidate turned Tax summary On and Inline comments Off. Flagsmith evaluated both configurations before each browser replay.' },
    { eyebrow: 'Observe the failure', title: 'The proposed configuration could not total the order.', body: 'The same recorded journey failed twice with the same checkout assertion while Tax summary was On and New checkout remained On.' },
    { eyebrow: 'Isolate the cause', title: 'Switchback isolated Tax summary from the two-flag change.', body: 'A real subset replay changed Tax summary alone and reproduced the same failure. Inline comments was the non-cause change, so it could remain Off.' },
    { eyebrow: 'Verify a workaround', title: 'Keep Inline comments Off. Turn Tax summary Off.', body: 'Two fresh browser replays passed with the workaround. Switchback then restored all original Flagsmith states and read them back.' },
  ];

  useEffect(() => {
    let frame = 0;
    const updateActiveStory = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        const focusY = window.innerHeight * 0.5;
        let nearest = 0;
        let nearestDistance = Number.POSITIVE_INFINITY;
        storySteps.current.forEach((step, index) => {
          if (!step) return;
          const bounds = step.getBoundingClientRect();
          const distance = Math.abs(bounds.top + bounds.height * 0.5 - focusY);
          if (distance < nearestDistance) {
            nearest = index;
            nearestDistance = distance;
          }
        });
        setActiveStory((current) => current === nearest ? current : nearest);
      });
    };
    window.addEventListener('scroll', updateActiveStory, { passive: true });
    window.addEventListener('resize', updateActiveStory);
    updateActiveStory();
    return () => {
      window.removeEventListener('scroll', updateActiveStory);
      window.removeEventListener('resize', updateActiveStory);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, []);

  const storyScenes = [
    <div className="stage-captures">
      <div className="stage-capture">
        <img src="/landing/checkout-baseline.png" alt="Baseline checkout with a successful order confirmation" />
        <div className="stage-result"><span>Baseline · passed twice</span><b>Order confirmed · sample order SWB-1042</b></div>
      </div>
      <div className="stage-capture">
        <img src="/landing/checkout-candidate-failure.png" alt="Candidate checkout with the observed total calculation error" />
        <div className="stage-result stage-result-failure"><span>Candidate · failure observed</span><b>We could not calculate your total.</b></div>
      </div>
    </div>,
    <div className="evaluation-compare">
      <div className="evaluation-config">
        <span>Original configuration · passed twice</span>
        <div><b>New checkout</b><i className="state-on">On</i></div>
        <div><b>Tax summary</b><i className="state-off">Off</i></div>
        <small>Flagsmith · same synthetic identity</small>
      </div>
      <ArrowRight className="evaluation-arrow" size={19} />
      <div className="evaluation-config candidate-config">
        <span>Candidate configuration · failure observed</span>
        <div><b>New checkout</b><i className="state-on">On</i></div>
        <div><b>Tax summary</b><i className="state-on">On</i></div>
        <div><b>Inline comments</b><i className="state-off">Off</i></div>
        <small>Two proposed changes</small>
      </div>
      <p className="stage-callout"><CheckCircle2 size={14} /> Same app. Same journey. Same synthetic identity.</p>
    </div>,
    <div className="failure-evidence">
      <div className="failure-screenshot"><img src="/landing/checkout-candidate-failure.png" alt="Captured checkout failure message from the actual candidate replay" /></div>
      <div className="failure-evidence-caption"><span><AlertCircle size={14} /> Failure reproduced twice</span><b>“We could not calculate your total.”</b><small>Both replays failed the same recorded success assertion.</small></div>
    </div>,
    <div className="illustrative-graph">
      <div className="graph-badge">Genuine Flagsmith · nine browser executions</div>
      <div className="graph-flow">
        <div className="graph-flow-step graph-flow-original"><span className="graph-flow-mark"><Check size={16} /></span><div><b>Original checkout</b><p>Same journey passed twice</p></div></div>
        <div className="graph-flow-step graph-flow-change"><span className="graph-flow-mark"><RefreshCw size={15} /></span><div><b>Two-flag candidate</b><p>Same failure reproduced twice</p></div></div>
        <div className="graph-flow-step graph-flow-compare"><span className="graph-flow-mark"><Search size={15} /></span><div><b>Tax summary isolated</b><p>One real subset replay reproduced the failure</p></div></div>
        <div className="graph-flow-step graph-flow-original"><span className="graph-flow-mark"><Check size={16} /></span><div><b>Workaround verified</b><p>Two independent replays passed</p></div></div>
      </div>
      <p>Nine actual browser executions from the latest saved investigation. The finding is scoped to this journey, identity, sandbox, and tested configuration.</p>
    </div>,
    <div className="workaround-card">
      <div className="workaround-top"><span className="workaround-icon"><RefreshCw size={17} /></span><span>Candidate workaround</span><span className="verified-pill">Verified · 2 fresh replays</span></div>
      <div className="workaround-row"><b>New checkout</b><span className="state-on">On</span><small>Unchanged in the saved baseline</small></div>
      <div className="workaround-row"><b>Tax summary</b><span className="state-off">Off</span><small>Failure-inducing change returned to baseline</small></div>
      <div className="workaround-row"><b>Inline comments</b><span className="state-off">Off</span><small>Non-cause change retained</small></div>
      <div className="workaround-foot"><CheckCircle2 size={15} /><span>Both independent workaround replays passed. The original sandbox state was restored and read back.</span></div>
    </div>,
  ];

  return <div className="landing">
    <header className="landing-nav"><a className="landing-brand-link" href="#top" aria-label="Switchback home"><Brand /></a><nav aria-label="Main navigation"><a href="#story">How it works</a><a href="#observed">Observed result</a><a href="https://github.com/Flagsmith/flagsmith" target="_blank" rel="noreferrer">Open-source Flagsmith <ExternalLink size={13} /></a></nav><button className="button button-small button-primary" onClick={onPlayground}>{hosted ? 'Run locally' : 'Launch playground'} <ArrowRight size={14} /></button></header>
    <main>
      <section className="landing-hero" id="top">
        <div className="hero-copy">
          <div className="eyebrow"><span className="eyebrow-dot" /> A debugging studio for Flagsmith</div>
          <h1>Same code.<br /><span>Different outcomes.</span></h1>
          <p>Feature flags are app switches. When two switches interact, the same browser journey can pass in one configuration and fail in another. Switchback replays that journey against genuine Flagsmith evaluations.</p>
          <div className="hero-actions"><button className="button button-primary" onClick={onPlayground}><Play size={14} /> {hosted ? 'Run the local playground' : 'Launch interactive playground'}</button><button className="text-link" onClick={onConnect}>Connect my application <ArrowRight size={14} /></button></div>
          <div className="hero-meta"><span><LockKeyhole size={13} /> Runs locally</span><span><Radio size={13} /> Self-hosted Flagsmith</span><span><Code2 size={13} /> Open source</span></div>
        </div>
        <div className="hero-visual" aria-label="Real local captures of the same checkout journey under two Flagsmith configurations">
          <div className="visual-topline"><span>One Northfield checkout</span><span className="visual-path">Same browser path · synthetic identity</span></div>
          <div className="outcome-pair">
            <figure className="outcome-card outcome-good"><figcaption><span className="outcome-status"><span className="status-dot status-green" /> Baseline · passed twice</span><span className="preview-flag"><span>Tax summary</span><b>Off</b></span></figcaption><div className="evidence-window"><div className="evidence-window-bar"><span>◦ ◦ ◦</span><span>Checkout</span><span>↗</span></div><img src="/landing/checkout-baseline.png" alt="Real baseline replay: Northfield checkout confirms sample order SWB-1042 with Tax summary off" /></div><div className="outcome-result"><span>Real baseline browser text</span><b>Order confirmed · sample order SWB-1042</b></div><span className="capture-caption">Original configuration · real browser capture</span></figure>
            <figure className="outcome-card outcome-bad"><figcaption><span className="outcome-status"><span className="status-dot status-red" /> Candidate · failed twice</span><span className="preview-flag preview-flag-bad"><span>Tax summary</span><b>On</b></span></figcaption><div className="evidence-window"><div className="evidence-window-bar"><span>◦ ◦ ◦</span><span>Checkout</span><span>↗</span></div><img src="/landing/checkout-candidate-failure.png" alt="Real candidate replay: the checkout displays ‘We could not calculate your total’ with Tax summary on" /></div><div className="outcome-result outcome-result-failure"><span>Real candidate browser text</span><b>We could not calculate your total. Please try again.</b></div><span className="capture-caption">Candidate configuration · real browser capture</span></figure>
          </div>
          <div className="hero-evidence-note"><ShieldCheck size={15} /><span>Verified example: a two-flag failure was reduced to Tax summary; two fresh workaround replays passed. Evidence is scoped to one synthetic identity and journey.</span></div>
        </div>
      </section>
      <section className="landing-story" id="story">
        <div className="story-heading"><div className="section-label">From flag change to browser evidence</div><h2>Follow one journey<br /><span>through different realities.</span></h2><p>Follow a recorded checkout through real Flagsmith evaluations, automated failure isolation, and two independent workaround replays.</p></div>
        <div className="story-layout">
          <div className="story-stage-column"><div className="story-stage-sticky"><div className="story-stage-card" data-active-scene={activeStory}>
            <div className="stage-card-head"><span className="stage-live-mark"><span />{activeStory < 3 ? 'Observed browser evidence' : activeStory === 3 ? 'Saved execution evidence' : 'Workaround status'}</span></div>
            <div className="stage-scene-stack" aria-label="Checkout evidence and investigation steps">
              {storyScenes.map((scene, index) => <div key={chapters[index].eyebrow} className={`stage-scene ${index === activeStory ? 'stage-scene-active' : ''}`} data-story-scene={index} aria-hidden={index !== activeStory}>{scene}</div>)}
            </div>
            <div className="stage-progress" role="progressbar" aria-label="Checkout story progress" aria-valuemin={1} aria-valuemax={chapters.length} aria-valuenow={activeStory + 1}>{chapters.map((chapter, index) => <span key={chapter.eyebrow} className={index === activeStory ? 'active' : index < activeStory ? 'complete' : ''} />)}</div>
          </div></div></div>
          <div className="story-chapters">
            {chapters.map((chapter, index) => <article className={`story-step ${index === activeStory ? 'story-step-active' : ''}`} key={chapter.eyebrow} data-story-index={index} ref={(element) => { storySteps.current[index] = element; }}><div className="story-step-index">{chapter.eyebrow}</div><h3>{chapter.title}</h3><p>{chapter.body}</p>{index === 2 && <a href="#observed" className="story-inline-link">See the actual run and recovery details <ArrowRight size={14} /></a>}</article>)}
          </div>
        </div>
      </section>
      <section className="landing-observed" id="observed">
        <div className="observed-heading"><span className="section-label">A verified example investigation</span><h2>Nine real executions. One isolated flag. A verified workaround.</h2><p>Self-hosted Flagsmith evaluated the same recorded checkout for the synthetic identity <b>switchback-playground</b>.</p></div>
        <div className="observed-grid">
          <article><span className="observed-number">2</span><b>Baseline passed twice</b><p>New checkout stayed On and Tax summary stayed Off; Inline comments stayed On.</p></article>
          <article><span className="observed-number observed-red">5</span><b>Failure reproduced and isolated</b><p>Two full-candidate failures, one reducer subset test, and two repeated minimal-candidate failures.</p></article>
          <article><span className="observed-number observed-violet">2</span><b>Workaround passed independently</b><p>Tax summary Off with Inline comments Off passed in two fresh browser replays.</p></article>
        </div>
        <div className="observed-disclaimer"><CheckCircle2 size={16} /><p><b>The original sandbox state was restored and read back.</b> The result covers one synthetic identity, one recorded journey, and one sandbox. It is evidence for this tested baseline, not a universal causal proof.</p></div>
        <details className="observed-run-detail"><summary>Open the exact run and recovery details</summary><div>
          <p>The recorded example contains nine real browser executions: two passing baseline runs, two repeatable full-candidate failures, one subset replay isolating <code>tax_summary</code>, two repeated minimal-candidate failures, and two independent workaround passes.</p>
          <p>The candidate changed <code>tax_summary</code> from Off to On and <code>inline_comments</code> from On to Off while <code>checkout_v2</code> stayed On. The workaround kept <code>inline_comments</code> Off and restored <code>tax_summary</code> to Off. Switchback restored all original Flagsmith states after each run and the final readback found no pending recovery.</p>
          <a href="/api/investigations/08e81cb1-f617-40d5-b1c6-4ef084b44058/export" download>Download the real investigation evidence <Download size={13} /></a>
        </div></details>
      </section>
      <section className="landing-bottom" id="launch"><div><div className="section-label">Start with the real playground</div><h2>Try the journey.<br /><span>Then follow the evidence.</span></h2></div><div className="landing-bottom-right"><p>Launch the preconfigured, self-hosted Flagsmith sandbox and open the Northfield checkout sample. Or connect an existing non-production Flagsmith environment through the developer workflow.</p><button className="button button-primary" onClick={onPlayground}><Play size={14} /> {hosted ? 'Run the local playground' : 'Launch interactive playground'} <ArrowRight size={15} /></button><button className="text-link" onClick={onConnect}>Connect my application <ArrowRight size={14} /></button><small><ShieldCheck size={13} /> Real service · server-held credentials · isolated configuration writes</small></div></section>
    </main>
    <footer className="landing-footer"><Brand compact /><span>Switchback · local developer tooling</span><span>Real Flagsmith · real browser evidence</span></footer>
  </div>;
}

function Sidebar({ page, navigate, connected }: { page: Page; navigate: (page: Page) => void; connected: boolean }) {
  const items: Array<{ key: Page; label: string; icon: typeof Home }> = [
    { key: 'overview', label: 'Overview', icon: Home }, { key: 'journeys', label: 'Journeys', icon: Compass },
    { key: 'investigations', label: 'Investigations', icon: GitBranch }, { key: 'release', label: 'Before you flip', icon: ShieldCheck },
  ];
  return <aside className="sidebar">
    <div className="sidebar-head"><Brand /><span className="sidebar-scope">LOCAL</span></div>
    <div className="workspace-switch" aria-label="Current workspace: Switchback local workspace"><span className="workspace-avatar">S</span><span><b>Switchback</b><small>Local workspace</small></span></div>
    <div className="side-section-label">WORKSPACE</div>
    <nav className="sidebar-nav">{items.map(({ key, label, icon: Icon }) => <button key={key} className={`nav-item ${page === key ? 'active' : ''}`} aria-label={label} title={label} onClick={() => navigate(key)}><Icon size={16} /><span className="nav-full-label">{label}</span><span className="nav-mobile-label">{key === 'overview' ? 'Home' : key === 'investigations' ? 'Runs' : key === 'release' ? 'Check' : label}</span></button>)}</nav>
    <div className="side-section-label side-label-row">CONNECTION <span className={`mini-status ${connected ? 'on' : ''}`} /></div>
    <button aria-label="Flagsmith" title="Flagsmith" className={`connection-link ${page === 'connect' || page === 'settings' ? 'selected' : ''}`} onClick={() => navigate('connect')}><span className="connection-icon"><Database size={15} /></span><span><b>Flagsmith</b><small>{connected ? 'Sandbox approved' : 'Not connected'}</small></span><span className={`connection-dot ${connected ? 'connected' : ''}`} /></button>
    <div className="sidebar-bottom"><div className="sidebar-bottom-rule" /><button className={`nav-item ${page === 'settings' ? 'active' : ''}`} aria-label="Settings" title="Settings" onClick={() => navigate('settings')}><Layers3 size={16} /><span>Settings</span></button><div className="local-note"><span><LockKeyhole size={12} /> LOCAL DATA</span><small>Journeys and evidence stay on this machine.</small></div></div>
  </aside>;
}

function Topbar({ page, connected, onNavigate, onHelp }: { page: Page; connected: boolean; onNavigate: (page: Page) => void; onHelp: () => void }) {
  const labels: Record<Page, string> = { overview: 'Overview', journeys: 'Journeys', investigations: 'Investigations', release: 'Before you flip', settings: 'Settings', connect: 'QuickConnect' };
  return <header className="topbar"><div className="breadcrumbs"><span>WORKSPACE</span><span className="crumb-slash">/</span><b>{labels[page].toUpperCase()}</b></div><div className="topbar-right"><button className={`top-connection ${connected ? 'ready' : ''}`} onClick={() => onNavigate('connect')}><span className={`connection-dot ${connected ? 'connected' : ''}`} />{connected ? 'Sandbox ready' : 'Sandbox disconnected'}</button><button className="icon-button" aria-label="Help · resume playground guide" title="Resume playground guide" onClick={onHelp}><CircleHelp size={17} /></button><span className="user-initial">S</span></div></header>;
}

function PageHeader({ eyebrow, title, description, action }: { eyebrow: string; title: string; description: string; action?: React.ReactNode }) {
  return <div className="page-header"><div><div className="page-eyebrow">{eyebrow}</div><h1>{title}</h1><p>{description}</p></div>{action && <div className="page-header-action">{action}</div>}</div>;
}

function StatusPill({ status }: { status: string }) {
  const styles: Record<string, string> = { complete: 'pill-green', passed: 'pill-green', failed: 'pill-red', partial: 'pill-amber', running: 'pill-blue', queued: 'pill-muted', inconclusive: 'pill-amber', cancelled: 'pill-muted' };
  return <span className={`status-pill ${styles[status] ?? 'pill-muted'}`}><span className="status-dot" />{status.replaceAll('-', ' ')}</span>;
}

function EmptyCanvas({ connected, onConnect, onJourneys }: { connected: boolean; onConnect: () => void; onJourneys: () => void }) {
  return <div className="empty-canvas">
    <div className="empty-orbit orbit-one" /><div className="empty-orbit orbit-two" /><div className="empty-node node-a"><span className="status-dot status-muted" /></div><div className="empty-node node-b"><span className="status-dot status-muted" /></div><div className="empty-node node-c"><span className="status-dot status-muted" /></div>
    <div className="empty-center"><span className="empty-icon"><GitBranch size={22} /></span><b>Your investigation graph starts here</b><p>Every node will represent a real browser execution against an evaluated Flagsmith configuration.</p><div className="empty-actions">{connected ? <button className="button button-primary button-small" onClick={onJourneys}>Choose a journey <ArrowRight size={14} /></button> : <button className="button button-primary button-small" onClick={onConnect}>Connect a sandbox <ArrowRight size={14} /></button>}</div></div>
    <div className="empty-caption">NO EXPERIMENTS RECORDED</div>
  </div>;
}

function FirstRun({ playground, onCheck, onLaunch, onConnect }: { playground: PlaygroundReadiness | null; onCheck: () => void; onLaunch: () => void; onConnect: () => void }) {
  return <div className="first-run">
    <section className="first-run-intro"><div className="page-eyebrow">THE SWITCHBACK PLAYGROUND</div><h2>Start with a real flag failure.</h2><p>Choose the built-in Flagsmith playground or connect an application you already run. Switchback only adds investigation history after genuine browser executions.</p><div className="first-run-proof"><span><ShieldCheck size={14} /> Real Flagsmith</span><span><GitBranch size={14} /> Isolated experiments</span><span><History size={14} /> Evidence from actual runs</span></div></section>
    <div className="first-run-choices">
      <section className="first-run-choice playground-choice"><div className="choice-head"><span className="choice-icon"><Play size={17} /></span><span className="setup-state"><span className={`status-dot ${playground?.state === 'ready' ? 'status-green' : 'status-amber'}`} /> {playground?.state === 'ready' ? 'INFRASTRUCTURE READY' : 'SETUP REQUIRED'}</span></div><div className="choice-kicker">A · BUILT-IN WORKSPACE</div><h3>Launch interactive playground</h3><p>Use the genuine self-hosted Flagsmith sandbox and its two sample applications. Switchback only marks it ready after live sandbox and app checks pass.</p><div className="choice-meta"><span><Database size={13} /> Flagsmith + Postgres</span><span><Activity size={13} /> Real browser replay</span></div><button className="button button-primary" onClick={onLaunch}><Play size={14} />{playground?.state === 'ready' ? 'Launch sample app' : 'Start interactive playground'}</button></section>
      <section className="first-run-choice connect-choice"><div className="choice-head"><span className="choice-icon"><PlugZap size={17} /></span><span className="setup-state setup-optional">FOR EXISTING PROJECTS</span></div><div className="choice-kicker">B · DEVELOPER CONNECTION</div><h3>Connect my application</h3><p>Use QuickConnect for a self-hosted Flagsmith environment and your own application. The existing isolation and release-safety checks still apply.</p><div className="choice-meta"><span><LockKeyhole size={13} /> Server-held API key</span><span><ShieldCheck size={13} /> Sandbox confirmation</span></div><button className="button button-secondary" onClick={onConnect}>Open QuickConnect <ArrowRight size={14} /></button></section>
    </div>
    <section className="setup-report"><div className="setup-report-head"><div><span className="panel-kicker">LOCAL PLAYGROUND CHECK</span><h3>{playground?.state === 'ready' ? 'Flagsmith sandbox and sample applications respond' : playground?.flagsmithReachable ? 'Flagsmith responds; bundled setup is incomplete' : 'The built-in playground is not ready yet'}</h3></div><button className="icon-button" aria-label="Recheck playground" title="Recheck playground" onClick={onCheck}><RefreshCw size={15} /></button></div><div className="setup-report-grid"><div className="setup-check"><span className={`setup-check-mark ${playground?.dockerComposeAvailable && playground.dockerComposeCheck === 'available' ? 'check-ready' : playground?.dockerComposeCheck === 'timed-out' || playground?.dockerComposeCheck === 'check-failed' ? 'check-unknown' : ''}`}>{playground?.dockerComposeAvailable ? <Check size={12} /> : playground?.dockerComposeCheck === 'timed-out' || playground?.dockerComposeCheck === 'check-failed' ? <CircleHelp size={12} /> : <X size={12} />}</span><div><b>Containers · optional</b><small>{dockerComposeLabel(playground)}</small></div></div><div className="setup-check"><span className={`setup-check-mark ${playground?.flagsmithReachable ? 'check-ready' : ''}`}>{playground?.flagsmithReachable ? <Check size={12} /> : <X size={12} />}</span><div><b>Genuine Flagsmith</b><small>{playground ? (playground.flagsmithReachable ? `Responding${playground.flagsmithVersion ? ` · ${playground.flagsmithVersion}` : ''}` : 'Not running on port 8000') : 'Checking local runtime…'}</small></div></div><div className="setup-check"><span className={`setup-check-mark ${playground?.sandboxVerified ? 'check-ready' : ''}`}>{playground?.sandboxVerified ? <Check size={12} /> : <X size={12} />}</span><div><b>Bundled sandbox</b><small>{playground ? (playground.sandboxVerified ? 'Credentials verified server-side' : playground.bundledCredentialsConfigured ? 'Verification failed' : 'Credentials not provisioned') : 'Checking local configuration…'}</small></div></div><div className="setup-check"><span className={`setup-check-mark ${playground?.sampleAppsReachable?.every(Boolean) ? 'check-ready' : ''}`}>{playground?.sampleAppsReachable?.every(Boolean) ? <Check size={12} /> : <X size={12} />}</span><div><b>Sample applications</b><small>{playground ? `${playground.sampleAppsReachable.filter(Boolean).length} of 2 responding` : 'Checking local configuration…'}</small></div></div><div className="setup-check"><span className="setup-check-mark"><HardDrive size={12} /></span><div><b>Host resources</b><small>{playground ? `${(playground.totalMemoryBytes / (1024 ** 3)).toFixed(0)} GiB RAM · ${(playground.availableDiskBytes / (1024 ** 3)).toFixed(1)} GiB free` : 'Reading memory and storage…'}</small></div></div></div><div className="setup-report-foot"><span><AlertCircle size={14} />{playground?.blockers[0] ?? (!playground ? 'Checking live services. No investigation will start until Flagsmith and both sample applications respond.' : playground.state === 'ready' ? 'The bundled playground is healthy. Record a journey or continue with a saved browser path.' : 'The runtime check returned no blocker detail. Recheck setup or connect a separate non-production project.')}</span><a href="https://docs.flagsmith.com/getting-started/run-locally-with-a-coding-agent" target="_blank" rel="noreferrer">Official setup requirements <ExternalLink size={12} /></a></div><small className="setup-report-note">Service health is live; saved paths and investigation history only appear after genuine recordings and browser runs.</small></section>
  </div>;
}

function Overview({ status, journeys, experiments, connected, playground, onCheckPlayground, onLaunchPlayground, onConnect, onNavigate, activeJob }: {
  status: WorkspaceStatus | null; journeys: Journey[]; experiments: Experiment[]; connected: boolean; playground: PlaygroundReadiness | null; onCheckPlayground: () => void; onLaunchPlayground: () => void; onConnect: () => void; onNavigate: (page: Page) => void; activeJob: Job | null;
}) {
  if (!connected && journeys.length === 0 && experiments.length === 0) {
    return <div className="workspace-content first-run-workspace"><PageHeader eyebrow="LOCAL WORKSPACE / REAL FLAGS, REAL EVIDENCE" title="Your investigation desk" description="Start from a genuine Flagsmith playground, or bring your own development environment." /><FirstRun playground={playground} onCheck={onCheckPlayground} onLaunch={onLaunchPlayground} onConnect={onConnect} /></div>;
  }
  const latest = experiments.slice(0, 4);
  return <div className="workspace-content">
    <PageHeader eyebrow="LOCAL WORKSPACE / INVESTIGATION ENGINE" title="Investigation workspace" description="Re-run a journey, explore configuration branches, and keep the evidence attached to every result." action={<button className="button button-primary" disabled={!connected || journeys.length === 0} onClick={() => onNavigate(journeys.length ? 'journeys' : 'connect')}><Plus size={15} /> New investigation</button>} />
    {activeJob && ['queued', 'running'].includes(activeJob.status) && <div className="active-run-banner"><LoaderCircle className="spin" size={16} /><div><b>{activeJob.type === 'investigation' ? 'Investigation running' : 'Replay running'}</b><small>{activeJob.events.at(-1)?.message ?? 'Preparing a browser context…'}</small></div><span>{activeJob.experimentIds.length} real {activeJob.experimentIds.length === 1 ? 'run' : 'runs'}</span></div>}
    <div className="overview-grid">
      <section className="panel graph-panel"><div className="panel-head"><div><span className="panel-kicker">BUTTERFLY EFFECT</span><h2>Experiment branches</h2></div><span className="panel-count">{experiments.length} RUNS</span></div>
        {experiments.length ? <div className="branch-list">{experiments.slice(0, 8).map((experiment) => <ExperimentRow key={experiment.id} experiment={experiment} onOpen={() => onNavigate('investigations')} />)}</div> : <EmptyCanvas connected={connected} onConnect={onConnect} onJourneys={() => onNavigate('journeys')} />}
        <div className="panel-foot"><span><span className="legend-dot dot-pass" />Passed</span><span><span className="legend-dot dot-fail" />Failed</span><span><span className="legend-dot dot-unknown" />Inconclusive</span><small>Nodes appear only after actual executions</small></div>
      </section>
      <div className="overview-side">
        <section className="panel connection-panel"><div className="panel-head"><div><span className="panel-kicker">FLAGSMLTH CONNECTION</span><h2>Sandbox status</h2></div><span className={`connection-dot large ${connected ? 'connected' : ''}`} /></div>
          {connected && status?.environment ? <><div className="environment-summary"><span className="env-icon"><Database size={17} /></span><div><b>{status.environment.environmentName}</b><small>{status.environment.apiUrl}</small></div></div><div className="connection-facts"><span><CheckCircle2 size={13} /> Environment verified</span><span>{status.environment.features.length} discovered flags</span><span>Key suffix ···{status.environment.environmentKeySuffix}</span></div><button className="text-button" onClick={onConnect}>Connection details <ArrowRight size={13} /></button></> : <><p className="muted-copy">Connect a designated development or sandbox environment to discover real flag states.</p><button className="button button-secondary button-small" onClick={onConnect}>Open QuickConnect <ArrowRight size={14} /></button></>}
        </section>
        <section className="panel count-panel"><span className="panel-kicker">LOCAL EVIDENCE</span><div className="count-row"><div><b>{status?.journeyCount ?? 0}</b><small>Journeys</small></div><div><b>{status?.experimentCount ?? 0}</b><small>Executions</small></div><div><b>{journeys.filter((journey) => journey.version > 0).length}</b><small>Saved paths</small></div></div><div className="count-note"><LockKeyhole size={12} /> Stored locally in <code>{status?.storagePath ?? '.switchback (local only)'}</code></div></section>
        <section className="panel quick-actions"><span className="panel-kicker">GET STARTED</span><button onClick={() => onNavigate('journeys')}><span className="quick-icon"><Activity size={15} /></span><span><b>Prepare a journey</b><small>Selectors, safe input, and assertions</small></span><ArrowRight size={14} /></button><button onClick={() => onNavigate('release')}><span className="quick-icon"><ShieldCheck size={15} /></span><span><b>Run a release check</b><small>Replay stored paths against a candidate</small></span><ArrowRight size={14} /></button></section>
      </div>
    </div>
    <section className="panel history-panel"><div className="panel-head"><div><span className="panel-kicker">LATEST EVIDENCE</span><h2>Recent executions</h2></div><button className="text-button" onClick={() => onNavigate('investigations')}>View all <ArrowRight size={13} /></button></div>{latest.length ? <div className="table-wrap"><table><thead><tr><th>JOURNEY</th><th>RESULT</th><th>FLAGS CHANGED</th><th>DURATION</th><th>WHEN</th></tr></thead><tbody>{latest.map((exp) => { const journey = journeys.find((item) => item.id === exp.journeyId); return <tr key={exp.id}><td><span className="table-primary">{journey?.name ?? 'Deleted journey'}</span><small>{exp.id.slice(0, 8)}</small></td><td><StatusPill status={exp.status} /></td><td>{exp.changedFlags.length ? exp.changedFlags.join(', ') : 'Baseline'}</td><td>{(exp.durationMs / 1000).toFixed(1)}s</td><td>{timeAgo(exp.startedAt)}</td></tr>; })}</tbody></table></div> : <div className="table-empty"><History size={15} />No executions yet. A replay will appear here with its actual status, evaluated flags, assertions, logs, and screenshot evidence.</div>}</section>
  </div>;
}

function ExperimentRow({ experiment, onOpen }: { experiment: Experiment; onOpen: () => void }) {
  const outcomeClass = experiment.status === 'passed' ? 'branch-pass' : experiment.status === 'failed' ? 'branch-fail' : 'branch-uncertain';
  return <button className={`branch-row ${outcomeClass}`} onClick={onOpen}><span className="branch-connector"><span className="branch-dot" /></span><span className="branch-content"><b>{experiment.changedFlags.length ? experiment.changedFlags.join(' + ') : 'Baseline configuration'}</b><small>{experiment.failureSignature ? `Assertion · ${experiment.failureSignature.split(':').at(-1)}` : experiment.error ?? `${experiment.identity} · ${new Date(experiment.startedAt).toLocaleString()}`}</small></span><StatusPill status={experiment.status} /><ArrowRight size={14} /></button>;
}

function timeAgo(value: string) {
  const seconds = Math.max(1, Math.floor((Date.now() - new Date(value).getTime()) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  return new Date(value).toLocaleDateString();
}

function JourneyEditor({ onSaved, onCancel }: { onSaved: (journey: Journey) => void; onCancel: () => void }) {
  const [name, setName] = useState('');
  const [appUrl, setAppUrl] = useState('http://127.0.0.1:4175');
  const [steps, setSteps] = useState<JourneyStep[]>([]);
  const [kind, setKind] = useState<'click' | 'assert-text' | 'fill' | 'navigate'>('click');
  const [selector, setSelector] = useState('');
  const [label, setLabel] = useState('');
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  useModalAccessibility(onCancel, true, saving);
  async function save() {
    if (!name.trim() || !appUrl.trim()) return setError('Add a name and application URL.');
    if (!steps.some((step) => step.type === 'assert-text')) return setError('Add at least one visible text assertion to define a successful journey.');
    setSaving(true); setError(null);
    try { const result = await api.createJourney({ name: name.trim(), appUrl, steps, allowMutatingRequests: false }); onSaved(result.journey); }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not save the journey.'); }
    finally { setSaving(false); }
  }
  function addStep() {
    const id = crypto.randomUUID();
    if (kind === 'navigate') setSteps((current) => [...current, { id, type: 'navigate', path: selector || '/' }]);
    else if (kind === 'click') setSteps((current) => [...current, { id, type: 'click', selector, label }]);
    else if (kind === 'fill') setSteps((current) => [...current, { id, type: 'fill', selector, label, value, synthetic: true }]);
    else setSteps((current) => [...current, { id, type: 'assert-text', selector, label, expected: value }]);
    setSelector(''); setLabel(''); setValue(''); setError(null);
  }
  return <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onCancel(); }}><section className="modal journey-modal" role="dialog" aria-modal="true" aria-labelledby="journey-modal-title">
    <div className="modal-head"><div><span className="panel-kicker">JOURNEY EDITOR</span><h2 id="journey-modal-title">New browser journey</h2></div><button className="icon-button" aria-label="Close editor" onClick={onCancel}><X size={17} /></button></div>
    <label className="field"><span>Journey name</span><input value={name} onChange={(e) => setName(e.target.value)} placeholder="Checkout · confirm an order" /></label>
    <label className="field"><span>Application URL</span><input value={appUrl} onChange={(e) => setAppUrl(e.target.value)} placeholder="http://127.0.0.1:4175" /><small>Switchback will allow browser requests only to this origin and the configured Flagsmith origin.</small></label>
    <div className="steps-header"><span>REPLAY STEPS</span><small>{steps.length} steps · manual editor</small></div>
    <div className="steps-list">{steps.map((step, index) => <div className="step-row" key={step.id}><span className="step-index">{String(index + 1).padStart(2, '0')}</span><span className="step-type">{step.type.replace('-', ' ')}</span><span className="step-description">{step.type === 'assert-text' ? `${step.label} → “${step.expected}”` : step.type === 'fill' ? `${step.label} · synthetic value` : step.type === 'navigate' ? step.path : step.label}</span><button className="icon-button tiny" onClick={() => setSteps((current) => current.filter((item) => item.id !== step.id))} aria-label="Remove step"><Trash2 size={13} /></button></div>)}{!steps.length && <div className="steps-empty">Define a short sequence, then add an assertion that describes the working outcome.</div>}</div>
    <div className="step-builder"><div className="step-builder-head"><span className="panel-kicker">ADD A STEP</span><select aria-label="Step type" value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}><option value="click">Click</option><option value="fill">Fill synthetic field</option><option value="assert-text">Assert visible text</option><option value="navigate">Navigate</option></select></div>
      <div className="step-fields"><label className="field"><span>{kind === 'navigate' ? 'Path on the app origin' : 'Stable CSS selector'}</span><input value={selector} onChange={(e) => setSelector(e.target.value)} placeholder={kind === 'navigate' ? '/' : '[data-testid="continue"]'} /></label>{kind !== 'navigate' && <label className="field"><span>Step label</span><input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Continue to confirmation" /></label>}{(kind === 'fill' || kind === 'assert-text') && <label className="field"><span>{kind === 'fill' ? 'Synthetic value' : 'Expected text'}</span><input value={value} onChange={(e) => setValue(e.target.value)} placeholder={kind === 'fill' ? 'Only test data' : 'Order confirmed'} /></label>}</div>
      {kind === 'fill' && <div className="safety-hint"><ShieldCheck size={13} />Do not add passwords, payment details, contact information, or real user data. Filled values are stored with this local journey.</div>}
      <button className="button button-secondary button-small" disabled={!selector || (kind !== 'navigate' && !label) || ((kind === 'fill' || kind === 'assert-text') && !value)} onClick={addStep}><Plus size={14} /> Add step</button>
    </div>
    {error && <div className="inline-error"><AlertCircle size={14} />{error}</div>}
    <div className="modal-actions"><button className="button button-quiet" onClick={onCancel}>Cancel</button><button className="button button-primary" onClick={() => void save()} disabled={saving}>{saving ? <LoaderCircle className="spin" size={15} /> : <Check size={15} />} Save journey</button></div>
  </section></div>;
}

function JourneysPage({ journeys, connected, onRefresh, onStart, onConnect }: { journeys: Journey[]; connected: boolean; onRefresh: () => Promise<void>; onStart: (journey: Journey, kind: 'replay' | 'investigation') => void; onConnect: () => void }) {
  const [showEditor, setShowEditor] = useState(false);
  const [showRecorderSetup, setShowRecorderSetup] = useState(false);
  const [selected, setSelected] = useState<Journey | null>(null);
  const [recording, setRecording] = useState<RecordingStatus | null>(null);
  const [recorderName, setRecorderName] = useState('Recorded browser journey');
  const [appUrl, setAppUrl] = useState('http://127.0.0.1:4175');
  const [recordSyntheticInputs, setRecordSyntheticInputs] = useState(false);
  const [allowMutatingRequests, setAllowMutatingRequests] = useState(false);
  const [writeAcknowledgement, setWriteAcknowledgement] = useState('');
  const [successText, setSuccessText] = useState('');
  const [busy, setBusy] = useState(false);
  const [recordingError, setRecordingError] = useState<string | null>(null);
  useModalAccessibility(() => setShowRecorderSetup(false), showRecorderSetup, busy);
  const refreshRecording = useCallback(async () => {
    const result = await api.recording();
    setRecording(result.recording);
  }, []);
  useEffect(() => { void refreshRecording().catch(() => undefined); }, [refreshRecording]);
  useEffect(() => {
    if (!recording?.active) return;
    const timer = window.setInterval(() => { void refreshRecording().catch(() => undefined); }, 800);
    return () => window.clearInterval(timer);
  }, [recording?.active, refreshRecording]);

  async function startRecording() {
    setBusy(true); setRecordingError(null);
    try {
      const result = await api.startRecording({
        name: recorderName,
        appUrl,
        allowMutatingRequests,
        recordSyntheticInputs,
        ...(allowMutatingRequests ? { writeAcknowledgement } : {}),
      });
      setRecording(result.recording);
      setShowRecorderSetup(false);
      setSuccessText('');
    } catch (reason) { setRecordingError(reason instanceof Error ? reason.message : 'The recorder could not start.'); }
    finally { setBusy(false); }
  }
  async function stopRecording() {
    setBusy(true); setRecordingError(null);
    try {
      const result = await api.stopRecording(successText);
      setRecording(null); setSelected(result.journey);
      await onRefresh();
    } catch (reason) { setRecordingError(reason instanceof Error ? reason.message : 'The journey could not be saved.'); }
    finally { setBusy(false); }
  }
  async function cancelRecording() {
    setBusy(true); setRecordingError(null);
    try { await api.cancelRecording(); setRecording(null); }
    catch (reason) { setRecordingError(reason instanceof Error ? reason.message : 'The recording could not be cancelled.'); }
    finally { setBusy(false); }
  }

  return <div className="workspace-content">
    <PageHeader eyebrow="RECORDED PATHS / REPLAY CONTRACTS" title="Journeys" description="Record a supported browser path, choose the text that means success, and replay it against a verified Flagsmith sandbox." action={<div className="journey-header-actions"><button className="button button-primary" onClick={() => setShowRecorderSetup(true)} disabled={Boolean(recording?.active)}><Radio size={15} /> Record journey</button><button className="text-button" onClick={() => setShowEditor(true)}>Create manually</button></div>} />
    {!connected && <div className="notice-bar"><AlertCircle size={15} /><span>Recording is available for local journeys. Connect a verified Flagsmith sandbox before replaying or investigating.</span><button className="text-button" onClick={onConnect}>QuickConnect <ArrowRight size={13} /></button></div>}
    {recording?.active && <section className="panel recording-panel"><div className="panel-head"><div><span className="panel-kicker">LIVE BROWSER RECORDING</span><h2>{recording.name}</h2></div><span className="recording-live"><span className="recording-pulse" />{recording.browserOpen ? 'Browser open' : 'Browser window closed'}</span></div><p>Interact with the separate browser window. Switchback is collecting supported clicks{recording.recordSyntheticInputs ? ', synthetic text and selection values' : ''}, and same-site navigation. Sensitive fields and other sites are blocked.</p><div className="recording-progress"><span><b>{recording.recordedStepCount}</b> actions captured</span><span><b>{recording.skippedInteractionCount}</b> unsupported or blocked actions</span><code>{recording.appUrl}</code></div><div className="recorder-stop-row"><label className="field"><span>Text that proves the journey succeeded</span><input value={successText} onChange={(event) => setSuccessText(event.target.value)} placeholder="Sample order accepted" /></label><button className="button button-primary" onClick={() => void stopRecording()} disabled={busy || !successText.trim()}><Check size={14} /> Stop & save</button><button className="button button-quiet" onClick={() => void cancelRecording()} disabled={busy}>Cancel</button></div>{recordingError && <div className="inline-error"><AlertCircle size={14} />{recordingError}</div>}</section>}
    {journeys.length ? <div className="journey-layout"><section className="journey-list">{journeys.map((journey) => <button className={`journey-card ${selected?.id === journey.id ? 'selected' : ''}`} key={journey.id} onClick={() => setSelected(journey)}><span className="journey-card-icon"><Activity size={16} /></span><span className="journey-card-main"><b>{journey.name}</b><small>{new URL(journey.appUrl).host} · {journey.steps.length} steps</small></span><span className="journey-version">v{journey.version}</span><ArrowRight size={14} /></button>)}</section>{selected && <section className="panel journey-detail"><div className="panel-head"><div><span className="panel-kicker">JOURNEY · VERSION {selected.version}</span><h2>{selected.name}</h2></div><span className="journey-recorded-badge">LOCAL PATH</span></div><div className="journey-url"><span>APP ORIGIN</span><code>{selected.appUrl}</code><span>{selected.steps.length} actions</span></div><div className="journey-step-detail">{selected.steps.map((step, index) => <div className="detail-step" key={step.id}><span className="step-index">{String(index + 1).padStart(2, '0')}</span><div><b>{step.type.replace('-', ' ')} · {step.type === 'assert-text' ? step.label : step.type === 'navigate' ? 'Application path' : step.label}</b><small>{step.type === 'assert-text' ? `Expected visible text: “${step.expected}”` : step.type === 'navigate' ? step.path : step.selector}</small></div><Check size={14} /></div>)}</div><div className="journey-detail-actions"><button className="button button-secondary" disabled={!connected} onClick={() => onStart(selected, 'replay')}><RefreshCw size={14} /> Replay</button><button className="button button-primary" disabled={!connected} onClick={() => onStart(selected, 'investigation')}><GitBranch size={14} /> Investigate flag changes</button></div><p className="fine-print">Recorded steps are local. Replay blocks other origins and non-GET requests unless you explicitly approved application writes. Flagsmith changes still require a verified sandbox.</p></section>}</div> : !recording?.active && <div className="empty-state-card"><span className="empty-icon"><Radio size={22} /></span><h2>No journeys saved</h2><p>Start the recorder, use the separate browser window, then stop and enter the visible text that means success. Switchback creates the replay path for you.</p><button className="button button-primary" onClick={() => setShowRecorderSetup(true)}><Radio size={15} /> Record a journey</button><span className="fine-print">Recording captures supported synthetic interactions; it does not create Flagsmith results.</span></div>}
    {showEditor && <JourneyEditor onCancel={() => setShowEditor(false)} onSaved={(journey) => { setShowEditor(false); setSelected(journey); void onRefresh(); }} />}
    {showRecorderSetup && <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) setShowRecorderSetup(false); }}><section className="modal recorder-modal" role="dialog" aria-modal="true" aria-labelledby="recorder-title"><div className="modal-head"><div><span className="panel-kicker">INSTRUMENTED BROWSER</span><h2 id="recorder-title">Record a journey</h2></div><button className="icon-button" aria-label="Close recorder setup" onClick={() => setShowRecorderSetup(false)} disabled={busy}><X size={17} /></button></div><label className="field"><span>Journey name</span><input value={recorderName} onChange={(event) => setRecorderName(event.target.value)} /></label><label className="field"><span>Application address</span><input value={appUrl} onChange={(event) => setAppUrl(event.target.value)} placeholder="http://127.0.0.1:4175" /><small>Use a local app or a public HTTPS test app. Only the bundled sample’s synthetic audience query is allowed; other query/fragment data is blocked.</small></label>{sampleAudienceTraits(appUrl).switchback_cohort && <label className="field"><span>Flagsmith audience</span><select value={sampleAudienceTraits(appUrl).switchback_cohort} onChange={(event) => { const url = new URL(appUrl); if (event.target.value === 'qa') url.searchParams.set('switchback_cohort', 'qa'); else url.searchParams.delete('switchback_cohort'); setAppUrl(url.href); }}><option value="standard">Standard audience</option><option value="qa">Preview QA segment</option></select><small>Real Flagsmith segment rules choose the checkout’s remote configuration. This selection is kept with the saved sample address.</small></label>}<label className="confirm-box"><input type="checkbox" checked={recordSyntheticInputs} onChange={(event) => setRecordSyntheticInputs(event.target.checked)} /><span><b>Save synthetic text and selection values</b><small>Off by default. Passwords, contact details, payment-like values, and sensitive fields are blocked even when enabled.</small></span></label><label className="confirm-box"><input type="checkbox" checked={allowMutatingRequests} onChange={(event) => { setAllowMutatingRequests(event.target.checked); setWriteAcknowledgement(''); }} /><span><b>This is a non-production app; replay may send its writes</b><small>Off by default. Replay requests to Flagsmith and other origins remain blocked.</small></span></label>{allowMutatingRequests && <label className="field"><span>Confirm application writes</span><input value={writeAcknowledgement} onChange={(event) => setWriteAcknowledgement(event.target.value)} placeholder="I understand replay can send application write requests" /></label>}{recordingError && <div className="inline-error"><AlertCircle size={14} />{recordingError}</div>}<div className="safety-hint"><ShieldCheck size={14} />Only one recorder browser opens. Nothing is saved until you stop and provide a non-sensitive success phrase.</div><div className="modal-actions"><button className="button button-quiet" onClick={() => setShowRecorderSetup(false)} disabled={busy}>Cancel</button><button className="button button-primary" onClick={() => void startRecording()} disabled={busy || !recorderName.trim() || !appUrl.trim() || (allowMutatingRequests && writeAcknowledgement !== 'I understand replay can send application write requests')}>{busy ? <LoaderCircle className="spin" size={15} /> : <Radio size={15} />}{busy ? 'Opening recorder…' : 'Start recording'}</button></div></section></div>}
  </div>;
}

function QuickConnect({ connection, onConnected, onDisconnect }: { connection: ConnectionSummary | null; onConnected: () => Promise<void>; onDisconnect: () => Promise<void> }) {
  const [apiUrl, setApiUrl] = useState('http://localhost:8000');
  const [environmentKey, setEnvironmentKey] = useState('');
  const [serverEnvironmentKey, setServerEnvironmentKey] = useState('');
  const [managementKey, setManagementKey] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [sandboxAcknowledgement, setSandboxAcknowledgement] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  async function connect() {
    setBusy(true); setError(null); setMessage(null);
    try {
      await api.connect({ apiUrl, environmentKey, serverEnvironmentKey, managementKey, sandboxAcknowledgement: sandboxAcknowledgement as typeof SANDBOX_CONFIRMATION });
      setServerEnvironmentKey('');
      setManagementKey('');
      setMessage('Flagsmith returned the environment and feature states. Both secret keys remain in server memory only.');
      await onConnected();
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not verify the Flagsmith connection.'); }
    finally { setBusy(false); }
  }
  async function disconnect() { await onDisconnect(); setMessage('Connection cleared from server memory.'); }
  return <div className="workspace-content connect-page">
    <PageHeader eyebrow="CONNECTIONS / FLAGSMLTH" title="QuickConnect" description="Connect a dedicated non-production Flagsmith environment. Switchback checks the environment name and stable IDs, then requires your explicit confirmation before enabling temporary writes." />
    {connection ? <div className="connect-grid"><section className="panel connect-form-panel"><div className="verified-heading"><span className="verified-mark"><Check size={16} /></span><div><b>Sandbox approved</b><small>Validated {new Date(connection.checkedAt).toLocaleString()}</small></div><StatusPill status="passed" /></div><div className="connection-detail-grid"><div><span>FLAGSMLTH API</span><code>{connection.apiUrl}</code></div><div><span>ENVIRONMENT</span><b>{connection.environmentName}</b></div><div><span>ENVIRONMENT ID</span><code>{connection.environmentId}</code></div><div><span>ENVIRONMENT KEY</span><code>······{connection.environmentKeySuffix}</code></div></div><div className="flags-inspector"><div className="panel-head"><div><span className="panel-kicker">LIVE DISCOVERY</span><h2>Environment flags</h2></div><span>{connection.features.length} found</span></div>{connection.features.map((flag) => <div className="flag-inspector-row" key={flag.stateId}><span className="flag-state-indicator"><span className={`status-dot ${flag.enabled ? 'status-green' : 'status-muted'}`} /></span><b>{flag.name}</b><code>{String(flag.value ?? 'no value')}</code><span className={`flag-state-label ${flag.enabled ? 'is-on' : ''}`}>{flag.enabled ? 'enabled' : 'disabled'}</span></div>)}</div><div className="connect-actions"><button className="button button-secondary" onClick={() => void onConnected()}><RefreshCw size={14} /> Refresh states</button><button className="button button-danger-quiet" onClick={() => void disconnect()}>Disconnect</button></div>{message && <div className="success-inline"><CheckCircle2 size={14} />{message}</div>}</section><section className="connect-aside"><div className="panel info-panel"><span className="panel-kicker">WHAT SWITCHBACK CAN DO</span><h3>Writes are sandbox-scoped</h3><p>Before each mutation Switchback checks the same environment and project IDs again. It records the original state first, verifies the candidate through the official SDK, then restores and reads back saved values.</p><ul><li><Check size={13} />Environment label and your explicit typed approval are both required.</li><li><Check size={13} />No production mutation controls exist.</li><li><Check size={13} />Runs serialize while a shared environment is changed.</li><li><AlertCircle size={13} />Segment or identity overrides may stop a candidate from evaluating as requested; that run fails closed.</li></ul></div><div className="panel info-panel"><span className="panel-kicker">CREDENTIAL HANDLING</span><h3>Management key is transient</h3><p>The key is sent only to the local backend and remains in process memory. A credential-free restore record stores only original feature states so the next connection can recover after a process crash.</p><span className="info-foot"><LockKeyhole size={13} />Do not expose the local server to a network.</span></div></section></div> : <div className="connect-grid"><section className="panel connect-form-panel"><div className="connect-form-title"><span className="connect-icon-large"><Database size={19} /></span><div><span className="panel-kicker">NEW CONNECTION</span><h2>Connect Flagsmith</h2></div></div><p className="form-intro">Use the public environment key for the sample app, its server-side SDK key for identity evaluation, and an authorized Management API key for discovery and sandbox changes.</p><label className="field"><span>Flagsmith API address</span><input value={apiUrl} onChange={(e) => setApiUrl(e.target.value)} placeholder="http://localhost:8000" autoComplete="url" /><small>For official local Docker setup, the dashboard and API are served at localhost:8000.</small></label><label className="field"><span>Sandbox environment key</span><input value={environmentKey} onChange={(e) => setEnvironmentKey(e.target.value)} placeholder="Paste the environment key" autoComplete="off" /></label><label className="field"><span>Server-side environment key</span><input type="password" value={serverEnvironmentKey} onChange={(e) => setServerEnvironmentKey(e.target.value)} placeholder="Server SDK key from Flagsmith" autoComplete="new-password" /><small>Find this under the environment’s server-side SDK keys. Switchback keeps it in server memory only.</small></label><label className="field"><span>Management API key</span><input type="password" value={managementKey} onChange={(e) => setManagementKey(e.target.value)} placeholder="Stored in memory for this process only" autoComplete="new-password" /><small>Switchback uses it only for authorized environment discovery and sandbox state changes.</small></label><label className="confirm-box"><input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} /><span><b>This is a dedicated non-production sandbox.</b><small>I authorize Switchback to temporarily change default feature states here and restore the captured values after each run.</small></span></label>
      {error && <div className="inline-error"><AlertCircle size={14} />{error}</div>}{message && <div className="success-inline"><CheckCircle2 size={14} />{message}</div>}
      <label className="field"><span>Confirm temporary writes</span><input value={sandboxAcknowledgement} onChange={(e) => setSandboxAcknowledgement(e.target.value)} placeholder={SANDBOX_CONFIRMATION} autoComplete="off" /><small>Type the sentence exactly. The environment name check is only one part of the sandbox gate.</small></label><button className="button button-primary connect-submit" onClick={() => void connect()} disabled={busy || !environmentKey || !serverEnvironmentKey || !managementKey || !confirmed || sandboxAcknowledgement !== SANDBOX_CONFIRMATION}>{busy ? <><LoaderCircle className="spin" size={15} /> Checking the real connection…</> : <>Validate connection <ArrowRight size={15} /></>}</button><div className="connect-key-note"><LockKeyhole size={13} />Both secret keys are cleared from this form after a successful connection.</div>
    </section><section className="connect-aside"><div className="panel info-panel setup-card"><span className="panel-kicker">OPTIONAL SELF-HOSTED SETUP</span><h3>For a separate Flagsmith instance</h3><p>This form is for an existing self-hosted environment. The bundled playground uses server-held credentials and configures its own connection internally. Flagsmith supports Docker Compose and manual installation; the Docker quick start requires Compose v2, 4 GB allocated to Docker, and ports 8000 and 8001.</p><div className="setup-code"><code>http://localhost:8000</code><span>Dashboard + API</span></div><div className="setup-code"><code>http://localhost:8000/api/v1/</code><span>SDK API base</span></div><a href="https://docs.flagsmith.com/deployment-self-hosting/hosting-guides/docker" target="_blank" rel="noreferrer">Official Docker guide <ExternalLink size={12} /></a><a href="https://docs.flagsmith.com/deployment-self-hosting/hosting-guides/manual-installation" target="_blank" rel="noreferrer">Official manual guide <ExternalLink size={12} /></a></div><div className="panel info-panel"><span className="panel-kicker">CONNECTION CHECKS</span><div className="checklist"><span><span className="checklist-number">01</span> Host URL is valid and redirects are blocked</span><span><span className="checklist-number">02</span> Management API resolves the exact environment</span><span><span className="checklist-number">03</span> Environment name passes the sandbox gate</span><span><span className="checklist-number">04</span> Default feature states are discovered</span></div></div></section></div>}
  </div>;
}

function PlaygroundGuide({ journeys, experiments, job, onRecord, onInvestigate, onDismiss }: { journeys: Journey[]; experiments: Experiment[]; job: Job | null; onRecord: () => void; onInvestigate: (journey: Journey) => void; onDismiss: () => void }) {
  const sampleOrigin = 'http://127.0.0.1:4175';
  const sampleJourney = journeys.find((journey) => {
    try { return new URL(journey.appUrl).origin === sampleOrigin; } catch { return false; }
  }) ?? null;
  const currentRunMatches = Boolean(sampleJourney && job?.type === 'investigation' && job.experimentIds.some((id) => experiments.some((experiment) => experiment.id === id && experiment.journeyId === sampleJourney.id)));
  const runActive = currentRunMatches && (job?.status === 'queued' || job?.status === 'running');
  const verifiedRun = currentRunMatches && job?.status === 'complete' && job.workaround?.status === 'verified';
  const exportedReport = job?.type === 'investigation' && currentRunMatches && job.status === 'complete' && job.experimentIds.length > 0;
  return <section className="panel playground-guide" aria-label="Guided Flagsmith playground">
    <div className="playground-guide-heading"><div><span className="panel-kicker">A REAL FLAGSMITH PLAYGROUND</span><h2>From checkout click to verified workaround</h2><p>Every step below uses the bundled Flagsmith sandbox and saved browser evidence. Nothing is pre-filled as an investigation result.</p></div><button className="icon-button" aria-label="Dismiss playground guide" title="Dismiss guide" onClick={onDismiss}><X size={15} /></button></div>
    <div className="playground-guide-steps">
      <article className="playground-guide-step is-ready"><span className="guide-step-number">01</span><div><b>Open the sample app</b><small>Try the checkout with the current live Flagsmith state.</small><a href={sampleOrigin} target="_blank" rel="noreferrer">Open Northfield checkout <ExternalLink size={12} /></a><a href={`${sampleOrigin}/?switchback_cohort=qa`} target="_blank" rel="noreferrer">Preview the QA segment <ExternalLink size={12} /></a></div></article>
      <article className={`playground-guide-step ${sampleJourney ? 'is-ready' : ''}`}><span className="guide-step-number">02</span><div><b>{sampleJourney ? 'Journey recorded' : 'Record your journey'}</b><small>{sampleJourney ? `${sampleJourney.name} · ${sampleJourney.steps.length} recorded steps` : 'Use the instrumented browser to capture supported actions and the success text.'}</small>{!sampleJourney && <button className="guide-step-action" onClick={onRecord}><Radio size={13} /> Record browser journey <ArrowRight size={12} /></button>}</div></article>
      <article className={`playground-guide-step ${runActive || verifiedRun ? 'is-ready' : ''}`}><span className="guide-step-number">03</span><div><b>{verifiedRun ? 'Failure isolated; workaround verified' : runActive ? 'Real browser experiments running' : 'Investigate the interaction'}</b><small>{verifiedRun ? `${job?.reduction?.minimal.join(' + ') || 'Failure cause'} isolated; workaround passed twice and original Flagsmith states were restored.` : runActive ? job?.events.at(-1)?.message : 'Two known sample flags are proposed. Switchback verifies the baseline, replays alternatives, and restores each temporary change.'}</small>{sampleJourney && !runActive && <button className="guide-step-action" onClick={() => onInvestigate(sampleJourney)}><Beaker size={13} /> {verifiedRun || currentRunMatches && job?.status === 'complete' ? 'Run sample again' : 'Run guided investigation'} <ArrowRight size={12} /></button>}</div></article>
      <article className={`playground-guide-step ${exportedReport ? 'is-ready' : ''}`}><span className="guide-step-number">04</span><div><b>{exportedReport ? 'Evidence report ready' : 'Inspect and export evidence'}</b><small>{exportedReport ? `${job?.experimentIds.length} actual runs · configuration restore verified` : 'The Butterfly Effect graph and browser captures appear after the real investigation completes.'}</small>{exportedReport && <a href={`/api/investigations/${job!.id}/export`} download>Download investigation evidence <Download size={12} /></a>}</div></article>
    </div>
    <div className="playground-guide-footer"><ShieldCheck size={14} /><span>One browser worker · synthetic identity · serialized Flagsmith changes · final state readback after each run</span></div>
  </section>;
}

function InvestigationsPage({ experiments, journeys, job, onCancel, onReplay, onRecord, onLaunch, onGuidedInvestigation, connected, showPlaygroundGuide, onDismissGuide }: { experiments: Experiment[]; journeys: Journey[]; job: Job | null; onCancel: () => void; onReplay: (journey: Journey) => void; onRecord: () => void; onLaunch: () => void; onGuidedInvestigation: (journey: Journey) => void; connected: boolean; showPlaygroundGuide: boolean; onDismissGuide: () => void }) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = experiments.find((experiment) => experiment.id === selectedId) ?? experiments[0] ?? null;
  const relatedRuns = selected ? experiments.filter((experiment) => experiment.investigationId === selected.investigationId).sort((left, right) => left.startedAt.localeCompare(right.startedAt)) : [];
  const baselineEvidence = relatedRuns.filter((experiment) => experiment.changedFlags.length === 0 && experiment.status === 'passed').at(-1) ?? null;
  const failureEvidence = selected?.status === 'failed' && selected.failureSignature
    ? selected
    : relatedRuns.find((experiment) => experiment.status === 'failed' && experiment.failureSignature) ?? null;
  const workaroundRuns = job?.workaround ? experiments.filter((experiment) => job.workaround!.experimentIds.includes(experiment.id)) : [];
  const verifiedWorkaround = workaroundRuns.find((experiment) => experiment.status === 'passed') ?? null;
  const failureFlags = job?.reduction?.minimal ?? [];
  const remedy = verifiedWorkaround && job?.workaround?.status === 'verified'
    ? failureFlags.map((name) => {
      const state = verifiedWorkaround.candidate[name] ?? verifiedWorkaround.baseline[name];
      return state ? `${name.replaceAll('_', ' ')} ${state.enabled ? 'On' : 'Off'}` : null;
    }).filter((value): value is string => Boolean(value)).join(' · ')
    : '';
  const retainedChanges = job?.workaround?.changedFlags.filter((name) => !failureFlags.includes(name)) ?? [];
  const grouped = useMemo(() => {
    const map = new Map<string, Experiment[]>();
    const chronological = [...experiments].sort((left, right) => left.startedAt.localeCompare(right.startedAt));
    for (const experiment of chronological) map.set(experiment.investigationId, [...(map.get(experiment.investigationId) ?? []), experiment]);
    return [...map.entries()].sort((left, right) => (right[1].at(-1)?.startedAt ?? '').localeCompare(left[1].at(-1)?.startedAt ?? ''));
  }, [experiments]);
  return <div className="workspace-content">
    <PageHeader eyebrow="INVESTIGATION HISTORY / ACTUAL RUNS" title="Investigations" description="Inspect the real configurations, browser assertions, failure signatures, screenshots, and execution traces saved locally." action={job && ['queued', 'running'].includes(job.status) ? <button className="button button-danger-quiet" onClick={onCancel}><X size={14} /> Cancel run</button> : undefined} />
    {showPlaygroundGuide && connected && <PlaygroundGuide journeys={journeys} experiments={experiments} job={job} onRecord={onRecord} onInvestigate={onGuidedInvestigation} onDismiss={onDismissGuide} />}
    {job && <div className="panel job-panel"><div className="job-heading"><div><span className="panel-kicker">CURRENT RUN · {job.type.toUpperCase()}</span><h2>{job.summary ?? job.events.at(-1)?.message ?? 'Queued for the sandbox…'}</h2></div><div className="job-heading-actions">{job.type === 'investigation' && !['queued', 'running'].includes(job.status) && job.experimentIds.length > 0 && <a className="button button-secondary" href={`/api/investigations/${job.id}/export`} download><Download size={14} /> Export evidence</a>}<StatusPill status={job.status} /></div></div>{['queued', 'running'].includes(job.status) ? <div className="job-events" aria-live="polite">{job.events.slice(-4).map((event) => <div className="job-event" key={event.seq}><span className="event-dot" /><span>{event.message}</span><time>{new Date(event.at).toLocaleTimeString()}</time></div>)}</div> : <details className="job-event-details"><summary>Execution trace · {job.events.length} events</summary><div className="job-events">{job.events.map((event) => <div className="job-event" key={event.seq}><span className="event-dot" /><span>{event.message}</span><time>{new Date(event.at).toLocaleTimeString()}</time></div>)}</div></details>}{(job.reduction || job.workaround) && <div className="investigation-proof-strip">{job.reduction && <div><small>ISOLATED FAILURE</small><b>{job.reduction.minimal.join(' + ') || 'No minimal set isolated'}</b><span>{job.reduction.minimality.replace('-', ' ')} · {job.reduction.trace.length} subset test{job.reduction.trace.length === 1 ? '' : 's'}</span></div>}{job.workaround && <div className={job.workaround.status === 'verified' ? 'proof-verified' : ''}><small>VERIFIED REMEDY</small><b>{remedy || 'No remedy verified'}</b>{retainedChanges.length > 0 && <span>Retained non-cause change: {retainedChanges.map((name) => name.replaceAll('_', ' ')).join(', ')}</span>}<span>{job.workaround.status} · {job.workaround.experimentIds.length} independent replay{job.workaround.experimentIds.length === 1 ? '' : 's'} · relative to this baseline</span></div>}</div>}</div>}
    {experiments.length ? <div className="investigation-layout"><section className="panel investigation-graph"><div className="panel-head"><div><span className="panel-kicker">BUTTERFLY EFFECT</span><h2>{grouped.length} investigation{grouped.length === 1 ? '' : 's'} · {experiments.length} executions</h2></div><span className="panel-count">REAL RUNS</span></div>{grouped.map(([id, items]) => <div className="investigation-group" key={id}><div className="investigation-group-head"><span className="group-branch-mark"><GitBranch size={14} /></span><div><b>Investigation {id.slice(0, 8)}</b><small>{new Date(items.at(-1)!.startedAt).toLocaleString()} · {items.length} executions</small></div><span className="group-classification">{items.at(-1)?.classification.replaceAll('-', ' ')}</span><a className="icon-button tiny investigation-export" href={`/api/investigations/${id}/export`} download aria-label={`Export evidence for investigation ${id.slice(0, 8)}`} title="Download saved investigation evidence"><Download size={13} /></a></div><div className="investigation-nodes">{items.map((experiment, index) => <button key={experiment.id} className={`investigation-node ${selected?.id === experiment.id ? 'selected' : ''}`} onClick={() => setSelectedId(experiment.id)}><span className={`node-marker ${experiment.status}`}><span /></span><span className="node-body"><b>{experiment.changedFlags.length ? experiment.changedFlags.join(' + ') : 'Baseline'}</b><small>{experiment.failureSignature ? `Assertion: ${experiment.failureSignature.split(':').at(-1)}` : experiment.error ?? `${experiment.identity} · ${experiment.durationMs}ms`}</small></span><StatusPill status={experiment.status} />{index < items.length - 1 && <span className="node-link" />}</button>)}</div></div>)}</section>
      <section className="panel evidence-panel"><div className="panel-head"><div><span className="panel-kicker">EXECUTION EVIDENCE</span><h2>{selected ? selected.changedFlags.length ? selected.changedFlags.join(' + ') : 'Baseline configuration' : 'Select a run'}</h2></div>{selected && <StatusPill status={selected.status} />}</div>{selected ? <ExperimentEvidence experiment={selected} journey={journeys.find((journey) => journey.id === selected.journeyId) ?? null} baseline={baselineEvidence} failure={failureEvidence} /> : <div className="evidence-empty"><Search size={18} /><p>Choose a node to inspect the exact flag states and browser evidence.</p></div>}</section></div> : <div className="empty-state-card"><span className="empty-icon"><GitBranch size={22} /></span><h2>{journeys.length ? 'Ready to investigate the checkout' : 'Record your checkout journey'}</h2><p>{journeys.length ? 'Choose the saved browser journey, then Switchback will run the baseline and candidate against genuine Flagsmith before it builds this graph.' : 'Launch the playground, open Northfield checkout, and record supported browser interactions. Switchback saves the journey only after the real recording is complete.'}</p>{journeys.length && connected ? <button className="button button-primary" onClick={() => onReplay(journeys[0]!)}><Beaker size={15} /> Investigate the saved checkout</button> : connected ? <button className="button button-primary" onClick={onRecord}><Radio size={15} /> Record a checkout journey</button> : <button className="button button-primary" onClick={onLaunch}><Play size={14} /> Launch interactive playground</button>}</div>}
  </div>;
}

function ExperimentEvidence({ experiment, journey, baseline, failure }: { experiment: Experiment; journey: Journey | null; baseline: Experiment | null; failure: Experiment | null }) {
  return <div className="evidence-content"><div className="evidence-overview"><div><span>JOURNEY</span><b>{journey?.name ?? 'Journey removed'}</b></div><div><span>IDENTITY</span><code>{experiment.identity}</code></div><div><span>CLASSIFICATION</span><b>{experiment.classification.replaceAll('-', ' ')}</b></div><div><span>DURATION</span><b>{(experiment.durationMs / 1000).toFixed(2)}s</b></div></div>
    <div className="evidence-section"><div className="evidence-section-title"><span>ACTUAL EVALUATED FLAGS</span><small>{Object.keys(experiment.candidate).length}</small></div>{Object.entries(experiment.candidate).map(([name, flag]) => <div className="evidence-flag" key={name}><span className={`status-dot ${flag.enabled ? 'status-green' : 'status-muted'}`} /><b>{name}</b><code>{String(flag.value ?? 'no value')}</code><span className={flag.enabled ? 'flag-state-label is-on' : 'flag-state-label'}>{flag.enabled ? 'on' : 'off'}</span></div>)}</div>
    <div className="evidence-section"><div className="evidence-section-title"><span>ASSERTIONS</span><small>{experiment.assertions.filter((item) => item.passed).length}/{experiment.assertions.length} passed</small></div>{experiment.assertions.length ? experiment.assertions.map((assertion) => <div className="assertion-row" key={assertion.id}><span className={`assertion-mark ${assertion.passed ? 'passed' : 'failed'}`}>{assertion.passed ? <Check size={12} /> : <X size={12} />}</span><div><b>{assertion.label}</b><small>Expected “{assertion.expected}” · observed “{assertion.actual}”</small></div></div>) : <p className="muted-copy">No assertion result was recorded.</p>}</div>
    {baseline?.screenshotPath && failure?.screenshotPath ? <div className="evidence-section"><div className="evidence-section-title"><span>SAME JOURNEY · TWO OUTCOMES</span><small>Actual browser captures</small></div><div className="evidence-comparison">{[{ record: baseline, label: 'Baseline · passed' }, { record: failure, label: 'Candidate · failed' }].map(({ record, label }) => <div className="evidence-comparison-card" key={record.id}><b>{label}</b><img src={`/api/experiments/${record.id}/evidence`} alt={`${label} browser screenshot`} /><small>{record.changedFlags.length ? record.changedFlags.join(' + ') : 'Original configuration'}</small></div>)}</div></div> : experiment.screenshotPath && <div className="evidence-section"><div className="evidence-section-title"><span>PLAYWRIGHT SCREENSHOT</span><small>Local artifact · sanitized form inputs</small></div><img className="evidence-screenshot" src={`/api/experiments/${experiment.id}/evidence`} alt="Sanitized Playwright screenshot from this execution" /></div>}
    {Boolean(experiment.error || experiment.evidence.consoleErrors.length || experiment.evidence.pageErrors.length || experiment.evidence.failedRequests.length) && <div className="evidence-section"><div className="evidence-section-title"><span>EXECUTION EVENTS</span><small>Sanitized metadata</small></div>{experiment.error && <div className="evidence-error"><AlertCircle size={13} />{experiment.error}</div>}{experiment.evidence.consoleErrors.map((line, i) => <div className="log-line" key={`console-${i}`}><span>CONSOLE</span><code>{line}</code></div>)}{experiment.evidence.pageErrors.map((line, i) => <div className="log-line" key={`page-${i}`}><span>PAGE ERROR</span><code>{line}</code></div>)}{experiment.evidence.failedRequests.map((item, i) => <div className="log-line" key={`req-${i}`}><span>{item.method}</span><code>{item.url} · {item.failure}</code></div>)}<div className="blocked-note">{experiment.evidence.blockedRequests} third-party or mutating requests blocked</div></div>}
    <div className="evidence-footer"><span>Recorded {new Date(experiment.startedAt).toLocaleString()}</span><span>Experiment {experiment.id.slice(0, 8)}</span></div>
  </div>;
}

function ReleasePage({ journeys, connected, onStart }: { journeys: Journey[]; connected: boolean; onStart: (journey: Journey, kind: 'replay' | 'investigation') => void }) {
  const [selected, setSelected] = useState<string[]>([]);
  return <div className="workspace-content"><PageHeader eyebrow="BEFORE YOU FLIP / CRITICAL JOURNEYS" title="Before you flip" description="Choose saved journeys and run them against a proposed sandbox configuration. Readiness applies only to these paths and test conditions." />
    <div className="release-caution"><ShieldCheck size={16} /><div><b>A release check is evidence, not a production approval.</b><small>Switchback only has access to the configured sandbox. Results cover selected journeys, synthetic identities, and the current assertions.</small></div></div>
    {journeys.length ? <div className="release-layout"><section className="panel release-journeys"><div className="panel-head"><div><span className="panel-kicker">SAVED CRITICAL PATHS</span><h2>Select journeys</h2></div><span>{selected.length} selected</span></div>{journeys.map((journey) => <label className="release-journey" key={journey.id}><input type="checkbox" checked={selected.includes(journey.id)} onChange={(e) => setSelected((items) => e.target.checked ? [...items, journey.id] : items.filter((id) => id !== journey.id))} /><span className="release-journey-icon"><Activity size={15} /></span><span><b>{journey.name}</b><small>{new URL(journey.appUrl).host} · {journey.steps.length} steps</small></span><span className="journey-version">v{journey.version}</span></label>)}</section><section className="panel release-config"><span className="panel-kicker">CANDIDATE CONFIGURATION</span><h2>Proposed flag states</h2><p>Release checks use the investigation replay engine. Select a journey to run; candidate flag changes are configured in the run dialog.</p><div className="release-compare"><div><span>BASELINE</span><b>Current sandbox state</b><small>Captured before each run</small></div><ArrowRight size={16} /><div><span>CANDIDATE</span><b>Temporary sandbox patch</b><small>Restored after each run</small></div></div><button className="button button-primary" disabled={!connected || selected.length !== 1} onClick={() => { const journey = journeys.find((item) => item.id === selected[0]); if (journey) onStart(journey, 'replay'); }}><Beaker size={14} /> Run selected journey</button>{selected.length > 1 && <small className="fine-print">Run one journey at a time for now. Each run uses a fresh isolated browser context.</small>}</section></div> : <div className="empty-state-card"><span className="empty-icon"><ShieldCheck size={22} /></span><h2>No critical journeys saved</h2><p>Save a small set of real user paths and assertions to make release checks meaningful.</p></div>}
  </div>;
}

function ToolingAuditPanel({ connected }: { connected: boolean }) {
  const [busy, setBusy] = useState(false);
  const [audit, setAudit] = useState<ToolingAudit | null>(null);
  const [error, setError] = useState<string | null>(null);
  async function check() {
    setBusy(true); setError(null); setAudit(null);
    try { setAudit((await api.auditTooling()).audit); }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not verify the Flagsmith developer tools.'); }
    finally { setBusy(false); }
  }
  return <section className="panel settings-card"><span className="panel-kicker">OFFICIAL FLAGSMITH TOOLS</span><h2>Verify your sandbox</h2><p>Check that the official CLI and MCP server read the same Flagsmith configuration as Switchback. The audit is read-only.</p><button className="button button-secondary" onClick={() => void check()} disabled={busy || !connected}>{busy ? <LoaderCircle className="spin" size={14} /> : <ShieldCheck size={14} />}{busy ? 'Checking Flagsmith tools…' : 'Run Flagsmith tooling check'}</button>{!connected && <p className="fine-print">Launch the bundled playground to connect its sandbox first.</p>}{error && <div className="inline-error" role="alert">{error}</div>}{audit && <div className="tooling-results" role="status"><p><CheckCircle2 size={14} />Official CLI {audit.cliVersion}: {audit.flagCount} flag states match</p><p><CheckCircle2 size={14} />{audit.mcpServer} MCP: {audit.mcpToolCount} tools discovered</p><small>Verified {audit.mcpReadTool} against {audit.environmentName}. No configuration changes were made.</small></div>}</section>;
}

function Settings({ onDeleteData, status, error }: { onDeleteData: () => Promise<void>; status: WorkspaceStatus | null; error: string | null }) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  async function clear() { try { await onDeleteData(); setMessage('Local journeys, experiment records, and screenshots deleted.'); setConfirmDelete(false); } catch (e) { setMessage(e instanceof Error ? e.message : 'Could not delete local data.'); } }
  return <div className="workspace-content"><PageHeader eyebrow="LOCAL WORKSPACE / CONTROLS" title="Settings" description="Review this local workspace’s storage and safety boundaries." />
    {status?.pendingRestore && <div className="notice-bar"><AlertCircle size={15} /><span>A previous run still needs restoration in Flagsmith environment {status.pendingRestore.environmentId} at {status.pendingRestore.apiOrigin}. Reconnect to that exact environment before starting another run.</span></div>}
    <div className="settings-grid"><ToolingAuditPanel connected={Boolean(status?.connected)} /><section className="panel settings-card"><span className="panel-kicker">LOCAL PERSISTENCE</span><h2>Journeys and evidence</h2><p>SQLite records and browser screenshots remain under <code>{status?.storagePath ?? '.switchback (local only)'}</code>. Flagsmith credentials stay in a restricted server-side config file and are never sent to the browser.</p><div className="settings-stats"><div><b>{status?.journeyCount ?? 0}</b><small>journeys</small></div><div><b>{status?.experimentCount ?? 0}</b><small>experiment records</small></div><div><b>{status?.connected ? 'Connected' : 'Disconnected'}</b><small>Flagsmith session</small></div></div></section><section className="panel settings-card"><span className="panel-kicker">LIVE RESOURCE USE</span><h2>Memory and local storage</h2><p>Measured from the running Switchback API and its local data folder.</p><div className="settings-stats"><div><b>{formatBytes(status?.resourceUsage.processRssBytes ?? 0)}</b><small>API memory</small></div><div><b>{formatBytes(status?.resourceUsage.dataDirectoryBytes ?? 0)}</b><small>stored locally</small></div><div><b>{formatBytes(status?.resourceUsage.availableDiskBytes ?? 0)}</b><small>free on volume</small></div></div><small>{status?.resourceUsage.screenshotCount ?? 0} screenshots · {formatBytes(status?.resourceUsage.screenshotBytes ?? 0)} retained</small></section><section className="panel settings-card"><span className="panel-kicker">THREAT MODEL</span><h2>Local developer machine</h2><ul className="threat-list"><li><Check size={13} />Backend binds to loopback only.</li><li><Check size={13} />Management key is restricted to server config; the browser never receives it.</li><li><Check size={13} />Production-named environments are rejected.</li><li><Check size={13} />Browser requests are restricted to the approved app and Flagsmith origins.</li><li><AlertCircle size={13} />The developer must use synthetic test data and a dedicated sandbox.</li></ul></section><section className="panel settings-card danger-zone"><span className="panel-kicker">DATA MANAGEMENT</span><h2>Delete local evidence</h2><p>Remove saved journeys, experiment records, and screenshots. This does not change Flagsmith configuration.</p>{error && <div className="inline-error"><AlertCircle size={13} />{error}</div>}{message && <div className="success-inline">{message}</div>}{confirmDelete ? <div className="delete-confirm"><span>Delete all local workspace evidence?</span><button className="button button-danger" onClick={() => void clear()}>Delete permanently</button><button className="text-button" onClick={() => setConfirmDelete(false)}>Cancel</button></div> : <button className="button button-danger-quiet" onClick={() => setConfirmDelete(true)}><Trash2 size={14} /> Delete local data</button>}</section></div>
  </div>;
}

function RunDialog({ journey, connection, initialMode, onClose, onReplay, onInvestigate }: { journey: Journey; connection: ConnectionSummary; initialMode: 'replay' | 'investigation'; onClose: () => void; onReplay: (candidate: Record<string, boolean>, identity: string) => Promise<void>; onInvestigate: (flags: string[], identity: string, budget: number) => Promise<void> }) {
  const [mode, setMode] = useState<'replay' | 'investigation'>(initialMode);
  const [identity, setIdentity] = useState('switchback-demo');
  const [budget, setBudget] = useState(16);
  const [selectedFlags, setSelectedFlags] = useState<string[]>([]);
  const [candidateFlags, setCandidateFlags] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useModalAccessibility(onClose, true, busy);
  async function start() {
    setBusy(true); setError(null);
    try {
      if (mode === 'investigation') await onInvestigate(selectedFlags, identity, budget);
      else await onReplay(Object.fromEntries(candidateFlags.map((name) => [name, !connection.features.find((item) => item.name === name)!.enabled])), identity);
      onClose();
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not queue the run.'); }
    finally { setBusy(false); }
  }
  return <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) onClose(); }}><section className="modal run-modal" role="dialog" aria-modal="true" aria-labelledby="run-dialog-title"><div className="modal-head"><div><span className="panel-kicker">{mode === 'investigation' ? 'EXPERIMENT ORCHESTRATION' : 'COUNTERFACTUAL REPLAY'}</span><h2 id="run-dialog-title">{mode === 'investigation' ? 'Investigate flag changes' : 'Replay this journey'}</h2></div><button className="icon-button" aria-label="Close run setup" onClick={onClose} disabled={busy}><X size={17} /></button></div><div className="run-journey-label"><Activity size={14} /><span>{journey.name}</span><small>{journey.steps.length} steps</small></div><div className="mode-toggle"><button className={mode === 'investigation' ? 'selected' : ''} onClick={() => setMode('investigation')}><GitBranch size={14} /> Isolate a failure</button><button className={mode === 'replay' ? 'selected' : ''} onClick={() => setMode('replay')}><RefreshCw size={14} /> Manual replay</button></div><label className="field"><span>Synthetic identity</span><input value={identity} onChange={(e) => setIdentity(e.target.value)} placeholder="switchback-demo" autoComplete="off" /><small>Switchback requires the <code>switchback-</code> prefix to keep runs away from real user identities.</small></label>
    <div className="flag-choice"><div className="steps-header"><span>{mode === 'investigation' ? 'CONFIGURATION CHANGES TO TEST' : 'TEMPORARY CANDIDATE OVERRIDES'}</span><small>{mode === 'investigation' ? `${selectedFlags.length} selected` : `${candidateFlags.length} selected`}</small></div>{connection.features.map((flag) => { const selected = mode === 'investigation' ? selectedFlags.includes(flag.name) : candidateFlags.includes(flag.name); return <label className="flag-choice-row" key={flag.stateId}><input type="checkbox" checked={selected} onChange={(e) => { const setter = mode === 'investigation' ? setSelectedFlags : setCandidateFlags; setter((items) => e.target.checked ? [...items, flag.name] : items.filter((name) => name !== flag.name)); }} /><span className={`status-dot ${flag.enabled ? 'status-green' : 'status-muted'}`} /><b>{flag.name}</b><small>{flag.enabled ? 'currently on' : 'currently off'}</small><span className={`toggle-preview ${selected ? 'changed' : ''}`}>{selected ? flag.enabled ? 'off' : 'on' : '—'}</span></label>; })}{!connection.features.length && <div className="steps-empty">No default feature states were discovered.</div>}</div>
    {mode === 'investigation' && <label className="field budget-field"><span>Experiment budget <b>{budget} runs</b></span><input type="range" min="4" max="32" step="1" value={budget} onChange={(e) => setBudget(Number(e.target.value))} /><small>Includes two baseline runs and two full-configuration runs. Search stops with partial evidence if the budget runs out.</small></label>}
    <div className="safety-hint"><ShieldCheck size={14} />The baseline must pass twice. The full candidate must fail twice with the same assertion before reduction begins. Each temporary patch is restored after its run.</div>{error && <div className="inline-error"><AlertCircle size={14} />{error}</div>}<div className="modal-actions"><button className="button button-quiet" onClick={onClose} disabled={busy}>Cancel</button><button className="button button-primary" onClick={() => void start()} disabled={busy || (mode === 'investigation' ? selectedFlags.length === 0 : candidateFlags.length === 0)}>{busy ? <LoaderCircle className="spin" size={15} /> : mode === 'investigation' ? <Beaker size={15} /> : <RefreshCw size={15} />}{mode === 'investigation' ? 'Start investigation' : 'Run candidate replay'} <ArrowRight size={14} /></button></div></section></div>;
}

function LocalSwitchbackApp() {
  const { status, journeys, experiments, error, refresh } = useWorkspace();
  const [playground, setPlayground] = useState<PlaygroundReadiness | null>(null);
  const [page, setPage] = useState<Page>(pageFromPath);
  const [isLanding, setIsLanding] = useState(() => !isApplicationPath());
  const [connection, setConnection] = useState<ConnectionSummary | null>(null);
  const [runJourney, setRunJourney] = useState<Journey | null>(null);
  const [runMode, setRunMode] = useState<'replay' | 'investigation'>('investigation');
  const [activeJob, setActiveJob] = useState<Job | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const launching = useRef(false);
  const [launchPending, setLaunchPending] = useState(false);
  useEffect(() => {
    if (!toast?.startsWith('The genuine Flagsmith sandbox is connected.')) return;
    const timer = window.setTimeout(() => setToast(null), 8000);
    return () => window.clearTimeout(timer);
  }, [toast]);
  const [showPlaygroundGuide, setShowPlaygroundGuide] = useState(savedGuideVisibility);

  function setGuideVisible(visible: boolean) {
    setShowPlaygroundGuide(visible);
    try { window.localStorage.setItem(playgroundGuideStorageKey, visible ? 'open' : 'closed'); }
    catch { /* The guide still works for this session when browser storage is disabled. */ }
  }

  const refreshConnection = useCallback(async () => {
    const result = await api.connection();
    setConnection(result.connection);
    await refresh();
  }, [refresh]);
  const refreshPlayground = useCallback(async () => {
    try { setPlayground(await api.playgroundStatus()); }
    catch { setPlayground(null); }
  }, []);
  useEffect(() => {
    void refreshConnection().catch(() => undefined);
    void refreshPlayground();
    void api.jobs().then(({ jobs }) => setActiveJob(jobs[0] ?? null)).catch(() => undefined);
    const listener = () => { setPage(pageFromPath()); setIsLanding(!isApplicationPath()); };
    window.addEventListener('popstate', listener);
    return () => window.removeEventListener('popstate', listener);
  }, [refreshConnection, refreshPlayground]);
  const navigate = useCallback((next: Page) => {
    setPage(next);
    setIsLanding(false);
    const path = next === 'overview' ? '/workspace' : next === 'connect' ? '/quickconnect' : '/workspace';
    window.history.pushState({}, '', path);
    if (next !== 'overview' && next !== 'connect') window.history.replaceState({}, '', `/workspace?view=${next}`);
  }, []);

  useEffect(() => {
    if (!activeJob || !['queued', 'running'].includes(activeJob.status)) return;
    const timer = window.setInterval(() => {
      void Promise.all([api.job(activeJob.id), refresh()]).then(([result]) => {
        setActiveJob(result.job);
      }).catch(() => undefined);
    }, 900);
    return () => window.clearInterval(timer);
  }, [activeJob?.id, activeJob?.status, refresh]);

  async function disconnect() { await api.disconnect(); await refreshConnection(); setConnection(null); }
  async function deleteData() { await api.deleteData(); setActiveJob(null); await refresh(); }
  async function queueReplay(candidate: Record<string, boolean>, identity: string) {
    if (!runJourney) return;
    const result = await api.createReplay({ journeyId: runJourney.id, candidate, identity });
    setActiveJob(result.job); setPage('investigations'); window.history.pushState({}, '', '/workspace?view=investigations');
  }
  async function queueInvestigation(changedFlags: string[], identity: string, maxExperiments: number) {
    if (!runJourney) return;
    const result = await api.createInvestigation({ journeyId: runJourney.id, changedFlags, identity, maxExperiments });
    setActiveJob(result.job); setPage('investigations'); window.history.pushState({}, '', '/workspace?view=investigations');
  }
  async function cancelActive() { if (activeJob) { await api.cancel(activeJob.id); const updated = await api.job(activeJob.id); setActiveJob(updated.job); } }
  async function connectDone() { await refreshConnection(); setGuideVisible(false); }
  function resumeGuide() {
    if (connection) {
      setGuideVisible(true);
      navigate('investigations');
    } else {
      void launchPlayground();
    }
  }
  async function launchPlayground() {
    if (launching.current) return;
    launching.current = true;
    setLaunchPending(true);
    const sampleWindow = window.open('about:blank', '_blank');
    if (sampleWindow) sampleWindow.opener = null;
    navigate('investigations');
    try {
      const result = await api.launchPlayground();
      setConnection(result.connection);
      setGuideVisible(true);
      await refresh();
      if (sampleWindow) sampleWindow.location.replace(result.sampleAppUrls[0]!);
      setToast(sampleWindow ? 'The genuine Flagsmith sandbox is connected. The checkout sample opened in a new tab.' : `The sandbox is connected. Open the checkout sample at ${result.sampleAppUrls[0]}.`);
    } catch (reason) {
      sampleWindow?.close();
      let launchMessage = reason instanceof Error ? reason.message : 'The bundled playground could not launch.';
      try {
        const readiness = await api.playgroundStatus();
        setPlayground(readiness);
        if (!readiness.flagsmithReachable) {
          launchMessage = `Playground setup required: ${launchMessage} The genuine local Flagsmith service is not responding at localhost:8000${readiness.dockerDaemonRunning ? '' : ', and no local Docker engine is running'}. No investigation was started.`;
        } else if (readiness.blockers.length) {
          launchMessage = `Playground setup required: ${launchMessage} ${readiness.blockers[0]} No investigation was started.`;
        }
      } catch { /* Keep the launch failure from the server if its readiness check is also unavailable. */ }
      navigate('overview');
      setToast(launchMessage);
    } finally {
      launching.current = false;
      setLaunchPending(false);
    }
  }
  async function runGuidedInvestigation(journey: Journey) {
    if (!connection) { setToast('Launch the bundled playground again to reconnect the genuine Flagsmith sandbox.'); return; }
    const changedFlags = ['tax_summary', 'inline_comments'].filter((name) => connection.features.some((feature) => feature.name === name));
    if (changedFlags.length !== 2 || new URL(journey.appUrl).origin !== 'http://127.0.0.1:4175') {
      setToast('The guided run requires a saved Northfield checkout journey and both bundled sample flags. No configuration was changed.');
      return;
    }
    try {
      const result = await api.createInvestigation({ journeyId: journey.id, identity: 'switchback-playground', changedFlags, maxExperiments: 16 });
      setActiveJob(result.job);
      setPage('investigations');
      window.history.pushState({}, '', '/workspace?view=investigations');
    } catch (reason) {
      setToast(reason instanceof Error ? reason.message : 'The guided investigation could not start.');
    }
  }
  const statusWithConnection = status ? { ...status, connected: Boolean(connection), environment: connection } : status;
  if (isLanding) return <Landing onPlayground={() => void launchPlayground()} onConnect={() => navigate('connect')} />;
  const savedSampleJourney = journeys.some((journey) => {
    try { return new URL(journey.appUrl).origin === 'http://127.0.0.1:4175'; } catch { return false; }
  });
  return <div className="app-shell"><Sidebar page={page} navigate={navigate} connected={Boolean(connection)} /><main className="app-main"><Topbar page={page} connected={Boolean(connection)} onNavigate={navigate} onHelp={resumeGuide} />
    {launchPending && <div className="notice-bar" role="status"><LoaderCircle className="spin" size={16} /><span>Preparing your playground and checking the real Flagsmith sandbox…</span></div>}
    {error && <div className="global-error"><AlertCircle size={14} />{error}</div>}
    {showPlaygroundGuide && page !== 'investigations' && <div className="guide-resume-bar"><div><b>{connection ? 'Playground walkthrough paused' : 'Playground walkthrough saved'}</b><small>{connection ? savedSampleJourney ? 'Your checkout journey is saved. Resume here to run or review its genuine investigation.' : 'Record the checkout path and success text, save it, then return here to investigate.' : 'Reconnect to the bundled Flagsmith playground to resume your recorded steps.'}</small></div><button className="button button-secondary button-small" onClick={resumeGuide}>{connection ? 'Resume walkthrough' : 'Reconnect playground'} <ArrowRight size={13} /></button></div>}
    {page === 'overview' && <Overview status={statusWithConnection} journeys={journeys} experiments={experiments} connected={Boolean(connection)} playground={playground} onCheckPlayground={() => void refreshPlayground()} onLaunchPlayground={() => void launchPlayground()} onConnect={() => navigate('connect')} onNavigate={navigate} activeJob={activeJob} />}
    {page === 'journeys' && <JourneysPage journeys={journeys} connected={Boolean(connection)} onRefresh={refresh} onStart={(journey, kind) => { setRunMode(kind); setRunJourney(journey); }} onConnect={() => navigate('connect')} />}
    {page === 'investigations' && <InvestigationsPage experiments={experiments} journeys={journeys} job={activeJob} onCancel={() => void cancelActive()} onReplay={(journey) => { setRunMode('investigation'); setRunJourney(journey); }} onRecord={() => navigate('journeys')} onLaunch={() => void launchPlayground()} onGuidedInvestigation={(journey) => void runGuidedInvestigation(journey)} connected={Boolean(connection)} showPlaygroundGuide={showPlaygroundGuide} onDismissGuide={() => setGuideVisible(false)} />}
    {page === 'release' && <ReleasePage journeys={journeys} connected={Boolean(connection)} onStart={(journey) => { setRunMode('replay'); setRunJourney(journey); }} />}
    {page === 'connect' && <QuickConnect connection={connection} onConnected={connectDone} onDisconnect={disconnect} />}
    {page === 'settings' && <Settings onDeleteData={deleteData} status={statusWithConnection} error={error} />}
  </main>
  {runJourney && connection && <RunDialog journey={runJourney} connection={connection} initialMode={runMode} onClose={() => setRunJourney(null)} onReplay={queueReplay} onInvestigate={queueInvestigation} />}
  {toast && <div className="toast"><span>{toast}</span><button aria-label="Dismiss message" onClick={() => setToast(null)}><X size={13} /></button></div>}
  </div>;
}

function HostedSwitchback() {
  const initialView = () => window.location.pathname === '/demo' ? 'demo' : window.location.pathname === '/' ? 'landing' : 'setup';
  const [view, setView] = useState(initialView);
  const [record, setRecord] = useState<{ journeys: Journey[]; experiments: Experiment[]; job: Job } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const navigate = (next: string) => { setView(next); window.history.pushState({}, '', next === 'landing' ? '/' : `/${next}`); window.scrollTo(0, 0); };
  useEffect(() => {
    const listener = () => setView(initialView());
    window.addEventListener('popstate', listener);
    return () => window.removeEventListener('popstate', listener);
  }, []);
  useEffect(() => {
    if (view !== 'demo' || record) return;
    let cancelled = false;
    void fetch('/demo/investigation.json').then(async (response) => {
      if (!response.ok) throw new Error('The saved evidence could not be loaded.');
      const report = await response.json();
      if (report.investigation?.status !== 'complete' || report.investigation?.workaround?.status !== 'verified' || report.experiments?.length !== 9) throw new Error('The published investigation is incomplete.');
      const journey: Journey = { ...report.journey, appUrl: `${report.journey.appOrigin}/?switchback_cohort=${report.journey.sampleAudience ?? 'qa'}`, allowMutatingRequests: false, createdAt: report.investigation.startedAt, updatedAt: report.investigation.finishedAt };
      const experiments: Experiment[] = report.experiments.map((experiment: Experiment & { screenshot?: unknown }) => ({ ...experiment, screenshotPath: experiment.screenshot ? `/demo/evidence/${experiment.id}.png` : null }));
      const job: Job = { ...report.investigation, type: 'investigation', experimentIds: experiments.map((experiment) => experiment.id) };
      if (!cancelled) setRecord({ journeys: [journey], experiments, job });
    }).catch((reason) => { if (!cancelled) setError(reason instanceof Error ? reason.message : 'Could not load the saved investigation.'); });
    return () => { cancelled = true; };
  }, [view, record]);
  if (view === 'landing') return <><div className="hosted-notice"><span>Self-hosted Flagsmith · real browser evidence</span><button onClick={() => navigate('demo')}>Explore the verified example <ArrowRight size={14} /></button></div><Landing hosted onPlayground={() => navigate('setup')} onConnect={() => navigate('setup')} /></>;
  return <div className="app-shell hosted-app"><main className="app-main"><header className="topbar"><Brand /><div className="hosted-header-actions"><button className="text-button" onClick={() => navigate('landing')}>Home</button><button className="button button-secondary button-small" onClick={() => navigate(view === 'demo' ? 'setup' : 'demo')}>{view === 'demo' ? 'Run locally' : 'Explore verified example'}</button><a className="text-button" href="https://github.com/Atharvahuja13/SwitchBack" target="_blank" rel="noreferrer">GitHub <ExternalLink size={13} /></a></div></header>
    {view === 'demo' ? <><div className="notice-bar hosted-evidence-notice"><ShieldCheck size={16} /><span><b>Recorded example · read-only.</b> These are nine actual saved executions against self-hosted Flagsmith, including the QA segment and remote checkout values. Run locally to record a new journey or start fresh experiments.</span></div>{error ? <div className="global-error" role="alert">{error}</div> : record ? <InvestigationsPage experiments={record.experiments} journeys={record.journeys} job={record.job} onCancel={() => undefined} onReplay={() => navigate('setup')} onRecord={() => navigate('setup')} onLaunch={() => navigate('setup')} onGuidedInvestigation={() => navigate('setup')} connected={false} showPlaygroundGuide={false} onDismissGuide={() => undefined} /> : <div className="workspace-content" role="status">Loading verified browser evidence…</div>}</>
    : <div className="workspace-content hosted-setup"><PageHeader eyebrow="YOUR OWN FLAGS, YOUR OWN EVIDENCE" title="Run the live playground locally" description="Switchback’s recorder and investigation engine run alongside genuine self-hosted Flagsmith. This public site shows the product and its saved execution evidence." /><section className="panel settings-card"><h2>One-time setup on Apple Silicon macOS</h2><p>Install Node.js 24, Python 3.12, uv, PostgreSQL 15 and Redis, then follow the repository’s setup guide. Switchback provisions its own dedicated Flagsmith sandbox and keeps your workspace empty until you record a journey.</p><pre><code>{'git clone https://github.com/Atharvahuja13/SwitchBack.git\ncd SwitchBack\nnpm ci\nnpx playwright install chromium\nnpm run setup:native\nnpm run dev'}</code></pre><p>Open <b>http://127.0.0.1:4173</b> and choose <b>Launch interactive playground</b>. Record the checkout, isolate the failing change, and verify a workaround.</p><a className="button button-primary" href="https://github.com/Atharvahuja13/SwitchBack#native-installation-and-limits" target="_blank" rel="noreferrer">Open the complete setup guide <ExternalLink size={14} /></a><p className="fine-print">The live browser engine and Flagsmith backend are not hosted by this Vercel site.</p></section></div>}
  </main></div>;
}

export default function App() {
  return import.meta.env.VITE_SWITCHBACK_HOSTED === '1' ? <HostedSwitchback /> : <LocalSwitchbackApp />;
}
