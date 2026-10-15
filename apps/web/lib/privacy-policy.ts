/**
 * The public privacy policy shown at /privacy.
 *
 * Approved by the owner on 15 October 2026 (entity, grievance officer and retention periods supplied by SGK).
 * deploy/scripts/launch-audit.sh FAILS for production if /privacy ever contains "[CONFIRM" again: change this text only
 * with approved wording.
 */
export interface PolicySection {
  heading: string;
  paragraphs?: string[];
  list?: string[];
  ordered?: boolean;
  table?: { head: string[]; rows: string[][] };
  after?: string[];
}

export const POLICY_UPDATED = '15 October 2026';

export const POLICY: PolicySection[] = [
  {
    heading: 'Who we are',
    paragraphs: [
      'Shri Guru Keshav Projects Pvt Ltd ("SGK", "we"), registered office: Survey No 77/1A, 4th Floor, Ammani Doddakera, SP Infra, near Toll Plaza, Hoskote Town, Hoskote Taluk, Karnataka 562114, runs the SGK Growth Partner platform at growthpartner.shrigurukeshavprojects.com. Growth Partners use it to register, verify their identity and book meeting cabins at SGK’s office. SGK is the Data Fiduciary for the personal data described here.',
      'This policy covers the Growth Partner platform only. It does not cover other SGK websites or offline dealings.',
      'Grievance Officer: M. Murali, muralicp101@gmail.com, at the registered office above. We respond within 30 days.',
    ],
  },
  {
    heading: 'What personal data we collect',
    paragraphs: ['We collect only what the platform needs to verify Growth Partners and run cabin bookings.'],
    table: {
      head: ['Who', 'Data', 'Where it comes from'],
      rows: [
        ['Growth Partner', 'Full name, mobile number, email address, age, gender, professional category', 'You, at registration'],
        ['Growth Partner', 'Profile picture', 'You, at registration'],
        ['Growth Partner', 'Identity documents: at least two of Aadhaar, PAN, driving licence, voter ID', 'You, at registration or resubmission'],
        ['Growth Partner', 'Company, designation, location (optional)', 'You, on your profile'],
        ['Growth Partner', 'Bookings: cabin, date, time, purpose, agenda, person requested, special requirements, status history', 'You, when booking'],
        ['Guests', 'Name, mobile number, optional email', 'The Growth Partner who books the meeting'],
        ['Visitors on the day', 'Check-in time and attendance', 'SGK reception, when scanning the meeting pass'],
        ['SGK staff', 'Name, work email, role, sign-in records', 'SGK'],
        ['Everyone who uses the site', 'IP address, browser type, time and type of each security-relevant action (sign-in, registration, booking change)', 'Your browser, automatically'],
      ],
    },
    after: ['We do not collect payment details, location tracking or biometric data. We do not use analytics or advertising tools.'],
  },
  {
    heading: 'Why we use it',
    paragraphs: ['We use your data on the basis of the consent you give at registration, and for legitimate uses the DPDP Act allows, such as complying with law and keeping the office secure.'],
    table: {
      head: ['Purpose', 'Data used'],
      rows: [
        ['Verify your identity and activate your account', 'Registration details, profile picture, identity documents'],
        ['Let you sign in securely', 'Mobile number, email address (one-time codes)'],
        ['Manage cabin bookings, approvals and rescheduling', 'Booking details, your name and GP ID'],
        ['Admit you and your guests at reception', 'Guest names and mobile numbers, meeting pass, check-in records'],
        ['Protect the platform from misuse and fraud', 'IP address, browser type, security and audit records'],
        ['Meet legal obligations and resolve disputes', 'The records above, for the periods below'],
      ],
    },
    after: ['We do not sell personal data, use it for advertising, or make automated decisions that have legal effects on you. SGK staff review registrations and bookings.'],
  },
  {
    heading: 'Sign-in codes, cookies and browser storage',
    paragraphs: [
      'Growth Partners sign in with a one-time code sent to their verified email address. Each code works once and expires after 5 minutes. Codes are stored only as a one-way hash, never in readable form.',
      'We use only cookies that the platform needs to work:',
    ],
    table: {
      head: ['Cookie', 'Purpose', 'Lasts'],
      rows: [
        ['Session cookies (access and refresh)', 'Keep you signed in', 'Until you sign out or the session ends'],
        ['Security token (CSRF)', 'Stop other websites from acting on your behalf', 'Same as your session'],
        ['Staff two-step sign-in cookie', 'Complete SGK staff sign-in', 'A few minutes'],
      ],
    },
    after: ['Your browser also keeps a short-lived note of a pending sign-in code request for the current tab only. We use no analytics, advertising or third-party tracking cookies.'],
  },
  {
    heading: 'Who we share it with',
    paragraphs: ['We share personal data only with service providers that run the platform for us, under contract, and only as much as each needs.'],
    table: {
      head: ['Provider', 'What they do', 'Data involved'],
      rows: [
        ['Hostinger (hosting)', 'Runs the server that stores the platform and its encrypted backups', 'All platform data, stored encrypted where described below'],
        ['Hostinger (email)', 'Sends one-time sign-in codes', 'Your email address and the code'],
      ],
    },
    after: ['Inside SGK, access depends on role: Admin reviews registrations and identity documents; leadership sees only meeting requests addressed to them; reception sees the day’s bookings and guests. We disclose data to authorities only when the law requires it. We do not sell or rent personal data.'],
  },
  {
    heading: 'How we protect it',
    list: [
      'Encryption: identity documents and profile pictures are encrypted (AES-256) before they are stored. Every connection to the site uses HTTPS.',
      'Malware scanning: every uploaded file is scanned before it is stored. Files that fail the scan are refused and not kept.',
      'Access control: staff have only the permissions their role needs. Staff sign in with a password plus an authenticator app. Documents open only through links that expire within minutes and are never cached.',
      'Monitoring: sign-ins, registrations, document views and booking changes are recorded in an audit log. Repeated sign-in attempts are limited and accounts are locked after repeated wrong codes.',
      'Backups: encrypted daily backups are kept on the server, protected by a separate passphrase.',
    ],
    after: ['If a personal data breach occurs, we will inform the Data Protection Board of India and affected people as the DPDP Act requires.'],
  },
  {
    heading: 'How long we keep it',
    paragraphs: ['We keep personal data only as long as the purpose needs it or the law requires.'],
    table: {
      head: ['Data', 'Kept for'],
      rows: [
        ['Account and profile of an active Growth Partner', 'While the account is active'],
        ['Identity documents', '12 months after the account is closed'],
        ['Rejected registrations and their documents', '6 months after rejection'],
        ['Bookings, guest details and check-in records', '3 years after the meeting date'],
        ['Security and audit records', '3 years'],
        ['Encrypted backups', '30 days'],
      ],
    },
    after: ['After these periods we delete the data or make it anonymous.'],
  },
  {
    heading: 'Your rights',
    paragraphs: ['Under the Digital Personal Data Protection Act, 2023 you can:'],
    ordered: true,
    list: [
      'Ask what personal data we hold about you and how we use it.',
      'Ask us to correct, complete or update it. You can edit your company, designation and location on your profile yourself.',
      'Ask us to erase it, unless we must keep it by law.',
      'Withdraw your consent. Withdrawal stops future use but does not affect what was done before. You will no longer be able to book cabins.',
      'Nominate a person to exercise these rights if you die or become unable to.',
      'Raise a grievance with our Grievance Officer, and then with the Data Protection Board of India if you are not satisfied.',
    ],
    after: ['To use these rights, email the Grievance Officer at muralicp101@gmail.com from the email address on your account. We may ask you to confirm your identity first.'],
  },
  {
    heading: 'Guests, children and changes',
    paragraphs: [
      'Guests. When you add guests to a booking, you confirm that they know you are sharing their name and mobile number with SGK so they can be admitted to the meeting. Guests can use the rights above by contacting the Grievance Officer.',
      'Children. The platform is for adults. Growth Partners must be at least 18. We do not knowingly collect data about children.',
      'Changes. If we change this policy we will update the date at the top and, for significant changes, tell registered Growth Partners by email before the change applies.',
    ],
  },
];
