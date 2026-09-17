import { describe, it, expect } from 'vitest';
import { classifyCheckoutOutcome, isStillOnPaymentForm, sanitizeCheckoutResultText } from '../src/seams.js';

describe('classifyCheckoutOutcome', () => {
  it('returns SUCCESS when success signals are present', () => {
    const result = classifyCheckoutOutcome('Payment successful. Thank you for your payment!', true);
    expect(result.status).toBe('SUCCESS');
    expect(result.reason).toContain('success signal');
  });

  it('detects receipt as a success signal', () => {
    const result = classifyCheckoutOutcome('Your receipt number is 12345', true);
    expect(result.status).toBe('SUCCESS');
  });

  it('returns FAILED when failure signals are present', () => {
    const result = classifyCheckoutOutcome('Payment declined: invalid card', true);
    expect(result.status).toBe('FAILED');
    expect(result.reason).toContain('failure signal');
  });

  it('detects "could not process" as failure', () => {
    const result = classifyCheckoutOutcome('We could not process your payment', true);
    expect(result.status).toBe('FAILED');
  });

  it('returns SUBMIT_NOT_CONFIRMED when submit was not confirmed', () => {
    const result = classifyCheckoutOutcome('No clear result page', false);
    expect(result.status).toBe('SUBMIT_NOT_CONFIRMED');
  });

  it('returns UNKNOWN when submitted but no clear signal', () => {
    const result = classifyCheckoutOutcome('Page loaded without any confirmation message', true);
    expect(result.status).toBe('UNKNOWN');
  });

  it('prefers failure over success when both signals appear', () => {
    const result = classifyCheckoutOutcome(
      'Payment successful. The payment was declined. please try again or use a different card.',
      true
    );
    expect(result.status).toBe('FAILED');
  });

  it('returns NO_PAYMENT_REQUIRED for no payments messages (stale hits)', () => {
    const result = classifyCheckoutOutcome(
      'There are no payments currently required for vehicle 1AAA111. Please use the Vehicle Rego Check service.',
      true
    );
    expect(result.status).toBe('NO_PAYMENT_REQUIRED');
    expect(result.reason).toContain('No outstanding payment');
  });

  it('does NOT treat BPOINT field-validation (success) as payment SUCCESS', () => {
    // Real false-positive text from WA DoT / BPOINT logs
    const formText =
      'payment lookup credit card details description vehicle licence renewal amount $55.10 ' +
      'we accept american express, mastercard or visa. cardholder name card number (success) ' +
      'expiry date (success) (success) cvn (success) process payment';
    const result = classifyCheckoutOutcome(formText, true);
    expect(result.status).not.toBe('SUCCESS');
    expect(result.status).toBe('UNKNOWN');
    expect(isStillOnPaymentForm(formText)).toBe(true);
  });

  it('detects WA decline banner while form chrome may still be present', () => {
    const declined =
      'payment lookup credit card details the payment was declined. please try again or use a different card. ' +
      'description vehicle licence renewal amount $55.10';
    const result = classifyCheckoutOutcome(declined, true);
    expect(result.status).toBe('FAILED');
  });

  it('does not treat bare word success/complete as success', () => {
    const result = classifyCheckoutOutcome('account details confirmation amount payment complete', true);
    expect(result.status).not.toBe('SUCCESS');
  });

  it('sanitize strips field validation markers', () => {
    const cleaned = sanitizeCheckoutResultText('card number (success) expiry (success)');
    expect(cleaned).not.toContain('(success)');
    expect(cleaned).toContain('card number');
  });

  it('treats redirect off payment form with thank-you as SUCCESS', () => {
    const result = classifyCheckoutOutcome(
      'payment lookup vehicle licence renewal amount $55.10 thank you for your payment receipt number 42',
      true,
      'https://online.transport.wa.gov.au/webExternal/onlinepayment/wicket/page?4'
    );
    expect(result.status).toBe('SUCCESS');
  });
});
