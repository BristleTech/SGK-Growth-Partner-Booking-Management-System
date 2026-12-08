/** The exact V0.5 consent wording, stored with the time it was given (P3-4 = A). Legal/DPDP review is a separate open item. */
export const CONSENT_TEXT =
  'I agree that SGK may use these details and documents to verify my identity, manage my bookings and contact me about them.';

/**
 * Registration form V2 (2026-12-08): the four statements the partner ticks. The exact wording is stored in
 * growth_partners.consent_text (joined by new lines) with the time; each tick time is in registration_details.
 * Terms clause 12 ("Privacy and data protection") carries the data-use consent the V0.5 checkbox used to give.
 */
export const REGISTRATION_DECLARATIONS = {
  bankDeclaration:
    'I declare that the account is in my own name and the details are true, and that SGK will pay commission only to this account by bank transfer, as full discharge of its obligation.',
  termsAccepted:
    'I have read and understood these Terms and Conditions of Engagement and accept them voluntarily, without coercion or inducement.',
  ndaAccepted:
    'I have read and understood this Non-Disclosure Agreement and accept it voluntarily, without coercion or inducement.',
  declaration: 'I hereby declare that all the information given above is true and correct.',
} as const;

/** Names the Terms of Engagement and NDA summary shown on the form; change it whenever that text changes. */
export const AGREEMENT_VERSION = 'GP-TERMS-NDA-2026-12';
