import { NAME } from '../../../project';

/** Dollar amounts, the same ones the support page offers. */
const AMOUNTS = [5, 10, 25, 50] as const;

export interface SupportAskProps {
  /** The support page, which takes the payment. It starts on the `amount` in its URL. */
  readonly supportUrl: string;
  readonly onOpenUrl: (url: string) => void;
}

/**
 * Asks for a donation. The amount is picked here and paid on the website, because extension
 * pages can't run Stripe's card form: it only works as a script loaded from Stripe.
 */
export function SupportAsk({ supportUrl, onOpenUrl }: SupportAskProps) {
  return (
    <section className="ob-ask">
      <div className="ob-ask-words">
        <h2 className="ob-note-title">A note from Joe, who makes {NAME}</h2>
        <p className="ob-note-text">
          {NAME} is free and open source. If {NAME} is useful to you, please consider a one-time or
          a monthly donation to allow me to continue to maintain it. Thank you for all of your
          support. 🙏
        </p>
      </div>
      <div className="ob-ask-give">
        <div className="ob-ask-amounts">
          {AMOUNTS.map((amount) => (
            <button
              key={amount}
              type="button"
              className="ob-amount"
              aria-label={`Donate $${amount}`}
              onClick={() => onOpenUrl(`${supportUrl}?amount=${amount}`)}
            >
              {`$${amount}`}
            </button>
          ))}
          <button
            type="button"
            className="ob-amount"
            aria-label="Other amount"
            onClick={() => onOpenUrl(supportUrl)}
          >
            Other
          </button>
        </div>
        <p className="ob-note-text">Once or monthly, paid through Stripe on feed-sanity.com.</p>
      </div>
    </section>
  );
}
