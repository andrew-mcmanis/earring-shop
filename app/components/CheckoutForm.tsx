'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useActionState, useEffect, useRef, useState } from 'react';
import { useCart } from './CartProvider';
import { ProductIcon } from './ProductIcon';
import { ProductImage } from './ProductImage';
import { createOrderAndIntent, type PlaceOrderState } from '../lib/orders';
import { StripePaymentStep } from './StripePaymentStep';
import { OrderAgreement } from './OrderAgreement';
import { CancelOrder } from './CancelOrder';
import { computeShipping } from '../lib/shipping';
import {
  beginCheckoutSubmission,
  clearReservationToken,
  forgetCheckoutAttempt,
  getOrCreateReservationToken,
  rememberCheckoutAttempt,
} from '../lib/reservation-token';

const initialState: PlaceOrderState = { status: 'idle' };

function Field({
  id,
  label,
  type = 'text',
  required = false,
  autoComplete,
  error,
  className = '',
}: {
  id: string;
  label: string;
  type?: string;
  required?: boolean;
  autoComplete?: string;
  error?: string;
  className?: string;
}) {
  return (
    <div className={`flex flex-col gap-1.5 ${className}`}>
      <label htmlFor={id} className="font-body text-sm font-medium text-ink">
        {label}
        {required && <span className="text-kraft-dark"> *</span>}
      </label>
      <input
        id={id}
        name={id}
        type={type}
        required={required}
        autoComplete={autoComplete}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        className={`font-body text-sm text-ink bg-white border rounded px-3 py-2.5 transition-colors duration-150 focus:outline-none focus:ring-2 focus:ring-kraft ${
          error ? 'border-red-500' : 'border-kraft-light focus:border-kraft'
        }`}
      />
      {error && (
        <p id={`${id}-error`} className="font-body text-xs text-red-600" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

export function CheckoutForm({ deliveryBase, paymentEnabled }: { deliveryBase: number; paymentEnabled: boolean }) {
  const { items, totalPrice, totalCount, clear, unavailableIds, refreshAvailability } = useCart();
  const router = useRouter();
  const [state, formAction, isPending] = useActionState(createOrderAndIntent, initialState);
  const [editing, setEditing] = useState(false);
  // Leave edit mode whenever a fresh client secret arrives (after an
  // edit+resubmit). Adjusting state during render off a changed value is React's
  // recommended alternative to a setState-in-effect for this case.
  const [secretShown, setSecretShown] = useState(state.clientSecret);
  if (state.clientSecret !== secretShown) {
    setSecretShown(state.clientSecret);
    if (state.clientSecret) setEditing(false);
  }
  const inPayment = Boolean(state.clientSecret) && !editing;
  const [method, setMethod] = useState<'delivery' | 'pickup'>('delivery');
  const [isGift, setIsGift] = useState(false);
  // Set after mount so SSR and first client render agree (empty), then filled.
  const [reservationToken, setReservationToken] = useState('');
  useEffect(() => {
    setReservationToken(getOrCreateReservationToken());
  }, []);

  // A new submission supersedes any earlier order before it's dispatched, so an older
  // payment return can't retire the token this submission claims with.
  const submittedToken = useRef('');
  function submitCheckout(formData: FormData) {
    const token = beginCheckoutSubmission();
    submittedToken.current = token;
    setReservationToken(token);
    formData.set('reservation_token', token);
    formAction(formData);
  }

  // Remember which order this token is now paying for, so a later payment return
  // can be matched to it. A newer order replaces an older one. Runs only for a new
  // server result, so an older order on screen is never linked to a newer token.
  useEffect(() => {
    if (state.status === 'success' && state.reference && state.paymentIntentId && submittedToken.current) {
      rememberCheckoutAttempt({
        token: submittedToken.current,
        reference: state.reference,
        paymentIntentId: state.paymentIntentId,
      });
    }
  }, [state]);

  // Fallback success (no Stripe): behave like before — store + redirect.
  useEffect(() => {
    if (state.status !== 'success' || state.clientSecret) return;
    // The server has just completed this submission, so its token is finished.
    if (clearReservationToken(submittedToken.current)) forgetCheckoutAttempt();
    try {
      sessionStorage.setItem(
        'blg-last-order',
        JSON.stringify({
          reference: state.reference ?? null,
          method: state.fulfilmentMethod ?? method,
          collection: state.collection ?? null,
          paid: false,
        }),
      );
    } catch {
      // sessionStorage unavailable — success page falls back to ref + generic copy.
    }
    clear();
    const q = state.reference ? `?ref=${encodeURIComponent(state.reference)}` : '';
    router.push(`/checkout/success${q}`);
  }, [state, method, clear, router]);

  // Re-check availability when the checkout loads and whenever the cart changes.
  useEffect(() => {
    void refreshAvailability();
  }, [refreshAvailability]);

  const hasUnavailable = items.some((i) => unavailableIds.has(i.id));

  const shipping = method === 'pickup' ? 0 : computeShipping(totalCount, deliveryBase);
  const total = totalPrice + shipping;

  if (state.status === 'success' && !state.clientSecret) {
    return (
      <p className="font-body text-sm text-ink-light py-20 text-center">Placing your order…</p>
    );
  }

  if (items.length === 0) {
    return (
      <div className="flex flex-col items-center text-center gap-3 py-20">
        <ProductIcon color="#D4B896" className="w-14 h-20" />
        <h2 className="font-heading text-3xl font-bold text-kraft-light">Your basket is empty</h2>
        <p className="font-body text-sm text-ink-light max-w-xs">
          Add something you love, then come back to check out.
        </p>
        <Link
          href="/"
          className="mt-2 bg-kraft text-cream font-body text-sm font-medium px-5 py-2.5 rounded hover:bg-kraft-dark transition-colors duration-200 focus:outline-none focus:ring-2 focus:ring-kraft focus:ring-offset-2"
        >
          Browse the collection
        </Link>
      </div>
    );
  }

  return (
    <div className="flex flex-col lg:flex-row gap-10">
      {/* Details form */}
      <form action={submitCheckout} className={`flex-1 flex flex-col gap-5 ${inPayment ? 'hidden' : ''}`} noValidate>
        <input
          type="hidden"
          name="items"
          value={JSON.stringify(items.map((i) => ({ id: i.id, qty: i.qty })))}
        />
        <input type="hidden" name="fulfilment_method" value={method} />
        {/* Only a delivery order can be a gift; false otherwise so the server never stores stray recipient data. */}
        <input type="hidden" name="is_gift" value={method === 'delivery' && isGift ? 'true' : 'false'} />
        <input type="hidden" name="reservation_token" value={reservationToken} />

        {state.status === 'error' && state.message && (
          <div
            role="alert"
            className="font-body text-sm text-red-700 bg-red-50 border border-red-200 rounded px-4 py-3"
          >
            {state.message}
          </div>
        )}

        <fieldset className="flex flex-col gap-4 border-0 p-0 m-0">
          <legend className="font-heading text-2xl font-bold text-ink mb-1">Your details</legend>
          <Field id="name" label="Full name" required autoComplete="name" error={state.fieldErrors?.name} />
          <div className="grid sm:grid-cols-2 gap-4">
            <Field id="email" label="Email" type="email" required autoComplete="email" error={state.fieldErrors?.email} />
            <Field id="phone" label="Phone" type="tel" autoComplete="tel" />
          </div>
        </fieldset>

        <fieldset className="flex flex-col gap-4 border-0 p-0 m-0">
          <legend className="font-heading text-2xl font-bold text-ink mb-1">How to get it</legend>

          <div className="flex flex-col sm:flex-row gap-3">
            {(['delivery', 'pickup'] as const).map((m) => (
              <label
                key={m}
                className={`flex-1 cursor-pointer rounded-lg border p-3 flex items-center gap-3 transition-colors duration-150 ${
                  method === m ? 'border-kraft bg-kraft/5' : 'border-kraft-light hover:border-kraft'
                }`}
              >
                <input
                  type="radio"
                  name="fulfilment_choice"
                  value={m}
                  checked={method === m}
                  onChange={() => setMethod(m)}
                  disabled={isPending}
                  className="h-4 w-4 accent-kraft cursor-pointer"
                />
                <span className="font-body text-sm">
                  <span className="font-medium text-ink">{m === 'delivery' ? 'Deliver' : 'Pick up'}</span>
                  <span className="block text-xs text-ink-light">
                    {m === 'delivery' ? 'Posted to your address' : 'Collect — free'}
                  </span>
                </span>
              </label>
            ))}
          </div>

          {/* Keep the address fields mounted (just hidden for pickup) so anything
              the customer typed survives toggling Deliver ↔ Pick up. The server
              nulls the address for pickup orders, so the hidden values are
              never stored. */}
          <div className={method === 'delivery' ? 'flex flex-col gap-4' : 'hidden'}>
            {/* Gift toggle — same capsule switch as FilterBar's "In stock only" */}
            <button
              type="button"
              role="switch"
              aria-checked={isGift}
              onClick={() => setIsGift((v) => !v)}
              disabled={isPending}
              className="group flex items-center gap-2.5 cursor-pointer focus:outline-none disabled:opacity-60 self-start"
            >
              <span
                className={`relative inline-flex h-5 w-9 flex-shrink-0 items-center rounded-full border transition-colors duration-150 group-focus-visible:ring-2 group-focus-visible:ring-kraft group-focus-visible:ring-offset-1 ${
                  isGift ? 'bg-kraft border-kraft' : 'bg-cream border-kraft-light'
                }`}
              >
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-white shadow-sm transition-transform duration-150 ${
                    isGift ? 'translate-x-[18px]' : 'translate-x-0.5'
                  }`}
                />
              </span>
              <span className="font-body text-sm text-ink">This is a gift — send it to someone else</span>
            </button>

            {isGift && (
              <Field
                id="recipient_name"
                label="Recipient's name"
                required
                autoComplete="off"
                error={state.fieldErrors?.recipient_name}
              />
            )}

            <Field
              id="address"
              label={isGift ? "Recipient's address" : 'Address'}
              required
              autoComplete={isGift ? 'off' : 'street-address'}
              error={state.fieldErrors?.address}
            />
            <div className="grid sm:grid-cols-2 gap-4">
              <Field id="city" label="Town / City" autoComplete={isGift ? 'off' : 'address-level2'} />
              <Field id="postcode" label="Postcode" autoComplete={isGift ? 'off' : 'postal-code'} />
            </div>
          </div>
          {method === 'pickup' && (
            <p className="font-body text-sm text-ink-light bg-cream-dark rounded-lg px-4 py-3">
              Collection details will be sent once your order&apos;s confirmed.
            </p>
          )}

          <div className="flex flex-col gap-1.5">
            <label htmlFor="notes" className="font-body text-sm font-medium text-ink">
              Order notes <span className="text-ink-light font-normal">(optional)</span>
            </label>
            <textarea
              id="notes"
              name="notes"
              rows={3}
              placeholder="Anything we should know — a delivery note or special request."
              className="font-body text-sm text-ink bg-white border border-kraft-light rounded px-3 py-2.5 transition-colors duration-150 focus:outline-none focus:ring-2 focus:ring-kraft focus:border-kraft resize-y"
            />
          </div>
        </fieldset>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="submit"
            disabled={isPending || hasUnavailable}
            className="bg-kraft text-cream font-body text-sm font-semibold px-6 py-3 rounded hover:bg-kraft-dark transition-colors duration-200 focus:outline-none focus:ring-2 focus:ring-kraft focus:ring-offset-2 disabled:opacity-60 disabled:cursor-not-allowed"
          >
            {isPending
              ? 'Placing order…'
              : hasUnavailable
                ? 'Remove sold-out items to continue'
                : paymentEnabled
                  ? 'Continue to payment'
                  : 'Place order'}
          </button>
          <CancelOrder disabled={isPending} />
        </div>
        <p className="font-body text-xs text-ink-light">
          {paymentEnabled
            ? "You'll pay securely by card on the next step."
            : "We'll email you to confirm payment and delivery."}
        </p>
        <OrderAgreement />
      </form>

        {inPayment && state.clientSecret && (
          <div className="flex-1">
            <StripePaymentStep
              key={state.clientSecret}
              clientSecret={state.clientSecret}
              reservationToken={reservationToken}
              reference={state.reference}
              method={state.fulfilmentMethod ?? method}
              collection={state.collection}
              onEdit={() => setEditing(true)}
            />
          </div>
        )}

      {/* Order summary */}
      <aside className="lg:w-80 flex-shrink-0" aria-label="Order summary">
        <div className="bg-cream-dark rounded-lg p-5 flex flex-col gap-4 lg:sticky lg:top-32">
          <h2 className="font-heading text-2xl font-bold text-ink">
            Order summary{totalCount > 0 ? ` (${totalCount})` : ''}
          </h2>
          <ul className="flex flex-col divide-y divide-kraft-light/50">
            {items.map((item) => (
              <li key={item.id} className="flex items-center gap-3 py-3 first:pt-0">
                <div
                  className="relative overflow-hidden w-12 h-12 rounded border border-kraft-light flex items-center justify-center flex-shrink-0"
                  style={{ backgroundColor: `${item.accentColor}12` }}
                >
                  <ProductImage
                    image={item.image}
                    accentColor={item.accentColor}
                    category={item.categorySlug}
                    alt={item.name}
                    sizes="48px"
                    iconClassName="w-5 h-7"
                  />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="font-body text-sm font-medium text-ink leading-tight">{item.name}</p>
                  <p className="font-body text-xs text-ink-light">Qty {item.qty}</p>
                  {unavailableIds.has(item.id) && (
                    <p className="font-body text-xs text-ink" role="alert">
                      Sold out — remove to continue.
                    </p>
                  )}
                </div>
                <span className="font-body text-sm font-semibold text-ink tabular-nums">
                  £{(item.price * item.qty).toFixed(2)}
                </span>
              </li>
            ))}
          </ul>
          <div className="flex flex-col gap-2 border-t border-kraft-light pt-3">
            <div className="flex items-center justify-between">
              <span className="font-body text-sm text-ink-light">Subtotal</span>
              <span className="font-body text-sm text-ink tabular-nums">£{totalPrice.toFixed(2)}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="font-body text-sm text-ink-light">
                {method === 'pickup' ? 'Collection' : 'Delivery'}
              </span>
              <span className="font-body text-sm text-ink tabular-nums">
                {shipping > 0 ? `£${shipping.toFixed(2)}` : 'Free'}
              </span>
            </div>
            <div className="flex items-center justify-between border-t border-kraft-light pt-2">
              <span className="font-body text-sm font-semibold text-ink">Total</span>
              <span className="font-body text-xl font-semibold text-ink tabular-nums">£{total.toFixed(2)}</span>
            </div>
          </div>
        </div>
      </aside>
    </div>
  );
}
