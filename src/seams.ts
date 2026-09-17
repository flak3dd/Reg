export type CheckoutStatus = 'SUCCESS' | 'FAILED' | 'SUBMIT_NOT_CONFIRMED' | 'FORM_NOT_FOUND' | 'UNKNOWN' | 'NO_PAYMENT_REQUIRED';

/**
 * Strip BPOINT/bootstrap field-validation noise that false-triggers on the word "success".
 * BPOINT marks valid card/expiry/CVN fields with sr-only "(success)" and has-success CSS
 * while the form is still open — that is NOT a payment outcome.
 */
export function sanitizeCheckoutResultText(resultText: string): string {
  let t = (resultText || '').toLowerCase();
  // Field validation markers (sr-only + bootstrap)
  t = t.replace(/\(success\)/g, ' ');
  t = t.replace(/has-success/g, ' ');
  t = t.replace(/displayfieldsuccess/g, ' ');
  t = t.replace(/glyphicon-ok/g, ' ');
  // Collapse whitespace
  t = t.replace(/\s+/g, ' ').trim();
  return t;
}

/** True when page still shows the open payment form (not a terminal result). */
export function isStillOnPaymentForm(resultText: string): boolean {
  const t = sanitizeCheckoutResultText(resultText);
  const hasProcessBtn =
    t.includes('process payment') ||
    t.includes('pay now') ||
    (t.includes('submit') && t.includes('card number'));
  const hasCardFields =
    (t.includes('card number') || t.includes('cardholder')) &&
    (t.includes('cvn') || t.includes('cvv') || t.includes('expiry'));
  // Terminal decline/receipt pages may still mention card fields in history; require process affordance.
  return hasProcessBtn && hasCardFields;
}

export function classifyCheckoutOutcome(
  resultText: string,
  submitted: boolean,
  currentUrl?: string
): { status: CheckoutStatus; reason: string } {
  const raw = (resultText || '').toLowerCase();
  const t = sanitizeCheckoutResultText(raw);
  const url = (currentUrl || '').toLowerCase();

  // Specific payment phrases only — never bare "success" / "complete" / "approved"
  // (those match form validation, breadcrumbs, and generic UI).
  // Avoid phrases that appear in WA wizard breadcrumbs (e.g. "Amount Payment Complete").
  const successSignals = [
    'payment successful',
    'payment approved',
    'transaction approved',
    'your payment is complete',
    'payment has been completed',
    'transaction has been completed',
    'payment confirmed',
    'payment received',
    'payment accepted',
    'your payment has been processed',
    'processed successfully',
    'thank you for your payment',
    'thank you for paying',
    'confirmation number',
    'receipt number',
    'receipt no',
    'reference number',
    'payment confirmation',
    'transaction successful',
    'authorisation successful',
    'authorization successful',
  ];
  const failSignals = [
    'payment was declined',
    'payment declined',
    'transaction declined',
    'card declined',
    'declined',
    'payment rejected',
    'transaction failed',
    'payment failed',
    'payment unsuccessful',
    'unsuccessful payment',
    'unable to process',
    'could not process',
    'invalid card',
    'not authorised',
    'not authorized',
    'authorisation failed',
    'authorization failed',
    'expired card',
    'invalid expiry',
    'invalid cvv',
    'invalid cvn',
    'incorrect card number',
    'please try again or use a different card',
    'try again or use a different card',
    'payment error',
    'processing error',
  ];

  const hasFail = failSignals.some((signal) => t.includes(signal));
  const hasSuccess = successSignals.some((signal) => t.includes(signal));

  // Prefer explicit failure over success when both appear (e.g. partial page update).
  if (hasFail && !hasSuccess) {
    return { status: 'FAILED', reason: 'Detected failure signal in page content' };
  }
  if (hasSuccess && !hasFail) {
    return { status: 'SUCCESS', reason: 'Detected success signal in page content' };
  }
  if (hasFail && hasSuccess) {
    return { status: 'FAILED', reason: 'Detected conflicting signals; failure takes precedence' };
  }

  // URL-based signals on return/callback pages (avoid bare path segments like /error in assets)
  if (
    /[?&#/](success|approved|receipt|confirmed)([=&?#/]|$)/i.test(url) ||
    url.includes('paymentsuccess') ||
    url.includes('payment-success') ||
    url.includes('payment_success')
  ) {
    return { status: 'SUCCESS', reason: 'Success signal detected in return URL' };
  }
  if (
    /[?&#/](declined|failed|reject|cancel)([=&?#/]|$)/i.test(url) ||
    url.includes('paymentfailed') ||
    url.includes('payment-failed') ||
    url.includes('payment_failed') ||
    url.includes('paymentdeclined')
  ) {
    return { status: 'FAILED', reason: 'Failure signal detected in return URL' };
  }

  if (t.includes('no payments currently required') || t.includes('no payment required')) {
    return { status: 'NO_PAYMENT_REQUIRED', reason: 'No outstanding payment for this plate' };
  }

  // Still on the BPOINT form after submit → not a terminal outcome yet (or submit never left the form).
  if (isStillOnPaymentForm(raw)) {
    if (!submitted) {
      return { status: 'SUBMIT_NOT_CONFIRMED', reason: 'Submit action was not confirmed' };
    }
    return {
      status: 'UNKNOWN',
      reason: 'Still on payment form after submit (no terminal receipt/decline message)',
    };
  }

  if (!submitted) {
    return { status: 'SUBMIT_NOT_CONFIRMED', reason: 'Submit action was not confirmed' };
  }

  // BPOINT success path redirects off the card form (ResponseCode==0 → RedirectionUrl).
  // Only treat form-exit as SUCCESS when there is a strong post-pay marker (not breadcrumb words).
  const formGone = !t.includes('process payment') && !t.includes('card number');
  const postPayMarker =
    t.includes('thank you') ||
    t.includes('receipt number') ||
    t.includes('receipt no') ||
    t.includes('confirmation number') ||
    t.includes('reference number') ||
    t.includes('payment successful') ||
    t.includes('payment received');
  if (formGone && postPayMarker) {
    return {
      status: 'SUCCESS',
      reason: 'Left payment form after submit with confirmation markers (approved redirect)',
    };
  }

  return { status: 'UNKNOWN', reason: 'No clear success or failure signal after submit' };
}
