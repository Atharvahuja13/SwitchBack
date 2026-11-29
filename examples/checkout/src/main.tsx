import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { createFlagsmithInstance } from '@flagsmith/flagsmith';
import { initializeSwitchbackFlagsmith } from '@switchback/flagsmith-adapter';
import { checkoutRemoteConfig, sampleAudienceTraits } from '../../../src/shared/audience';
import './styles.css';

type Flags = Record<string, { enabled: boolean; value: string | number | boolean | null }>;
const flagsmith = createFlagsmithInstance();

function Checkout() {
  const [flags, setFlags] = useState<Flags | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [ready, setReady] = useState(false);
  const identity = new URLSearchParams(window.location.search).get('switchback_identity') ?? 'switchback-sample-checkout';
  const environmentKey = import.meta.env.VITE_FLAGSMITH_ENVIRONMENT_KEY as string | undefined;
  const apiUrl = import.meta.env.VITE_FLAGSMITH_API_URL as string | undefined;

  useEffect(() => {
    let cancelled = false;
    async function loadFlags() {
      if (!apiUrl || !environmentKey || environmentKey.startsWith('replace-')) {
        setError('Connect this sample app to a real Flagsmith development environment. Copy .env.example to .env.local and add its environment key.');
        return;
      }
      try {
        await initializeSwitchbackFlagsmith(flagsmith, { apiUrl, environmentKey, identity, traits: sampleAudienceTraits(window.location.href) });
        if (!cancelled) { setFlags(window.__SWITCHBACK_EVALUATION__?.flags ?? {}); setReady(true); }
      } catch {
        if (!cancelled) setError('Flagsmith could not be reached. Check the API URL, environment key, and local instance status.');
      }
    }
    void loadFlags();
    return () => { cancelled = true; void flagsmith.close(0); };
  }, [apiUrl, environmentKey, identity]);

  const newCheckout = Boolean(flags?.['checkout_v2']?.enabled);
  const taxSummary = Boolean(flags?.['tax_summary']?.enabled);
  const config = checkoutRemoteConfig(flags?.['checkout_v2']?.value);
  const tax = taxSummary ? 48 * config.taxRate : 0;

  function placeOrder() {
    if (!ready) return;
    setMessage('');
    setError('');
    // Deliberately seeded sample defect: these two independently useful options
    // share a formatter path that breaks only when both are enabled together.
    if (newCheckout && taxSummary) {
      setError('We could not calculate your total. Please try again.');
    } else {
      setMessage('Order confirmed · sample order SWB-1042');
    }
  }

  return <main className="checkout-app">
    <header className="shop-header"><a className="north-wordmark" href="#">north<span>field</span></a><nav><a href="#catalog">Shop</a><a href="#story">Our story</a></nav><button className="bag-button">Bag <span>1</span></button></header>
    <div className="checkout-breadcrumb"><a href="#bag">Your bag</a><span>/</span><b>Checkout</b><span className="sample-pill">SAMPLE APP</span></div>
    <div className="checkout-layout">
      <section className="checkout-main">
        <div className="checkout-step-label"><span>01</span> DELIVERY</div>
        <div className="delivery-address"><div><b>Ship to</b><small>Synthetic test address</small></div><button>Change</button></div>
        <div className="checkout-step-label second"><span>02</span> PAYMENT</div>
        <div className="payment-placeholder"><div className="payment-icon">✳</div><div><b>Test payment method</b><small>No card data is collected or sent.</small></div><span className="test-only">LOCAL DEMO</span></div>
        <div className="checkout-step-label second"><span>03</span> REVIEW ORDER</div>
        <div className="order-item"><div className="tote-art"><span>n</span></div><div className="item-meta"><b>Everyday canvas tote</b><small>Natural · One size</small><small>Qty 1</small></div><b className="item-price">$48.00</b></div>
        <div className="feature-row"><span>Flagsmith audience</span><span className="feature-value" data-testid="audience-label">{sampleAudienceTraits(window.location.href).switchback_cohort === 'qa' ? 'Preview QA' : 'Standard'}</span></div><div className="feature-row"><span>Delivery configuration</span><span className="feature-value" data-testid="delivery-config">{config.delivery}</span></div><div className="feature-row"><span>Express checkout</span><span className={`feature-value ${newCheckout ? 'active' : ''}`}>{newCheckout ? 'Available' : 'Standard'}</span></div>
        {taxSummary && <div className="feature-row"><span>Tax breakdown</span><span className="feature-value active">Shown at checkout</span></div>}
        <button className="place-order" data-testid="place-order" disabled={!ready} aria-busy={!ready} onClick={placeOrder}>Place sample order <span>→</span></button>
        <div className="result-wrap" aria-live="polite">{message && <p className="checkout-result success" data-testid="checkout-result" role="status">{message}</p>}{error && <p className="checkout-result failure" data-testid="checkout-result" role="alert">{error}</p>}</div>
        {!ready && !error && <div className="sample-loading">Loading real Flagsmith configuration…</div>}
        {error && !ready && <p className="connection-error" role="alert">{error}</p>}
      </section>
      <aside className="order-summary"><div className="summary-heading"><span>ORDER SUMMARY</span><span>01 ITEM</span></div><div className="summary-line"><span>Subtotal</span><b>$48.00</b></div><div className="summary-line"><span>Shipping</span><b className="free">Free</b></div><div className="summary-line"><span>Estimated tax</span><b>{taxSummary ? `$${tax.toFixed(2)}` : 'Calculated next'}</b></div><div className="summary-total" data-testid="summary-total"><span>Total</span><b>{`$${(48 + tax).toFixed(2)}`}</b></div><div className="secure-note">✦ <span>Secure sample checkout<br /><small>This demo does not accept or process payment.</small></span></div></aside>
    </div>
    <footer className="shop-footer"><span>northfield</span><span>Developer controlled · Synthetic order only</span><span className="identity-label">{identity}</span></footer>
  </main>;
}

createRoot(document.getElementById('root')!).render(<Checkout />);
