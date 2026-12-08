/**
 * Registration form V2 (Bhargav's design, 2026-12-08): the summaries of the Terms and Conditions of Engagement and the
 * Non-Disclosure Agreement shown in Step 2, and the four statements the partner ticks. The API keeps the same four
 * statements (apps/api/src/partners/consent.ts) and stores them with the time; keep both copies word for word the same.
 * If the summaries change, also change AGREEMENT_VERSION in that file.
 */
export const TERMS_OF_ENGAGEMENT: Array<[string, string]> = [
  ["1. Definitions", "Growth Partner ID, Registered Lead (registered in writing before first introduction), Closed Deal (investment: agreement executed and amount paid directly to landowner with proof; land: JD/JV agreement registered), Commission Schedule, Confidential Information."],
  ["2. Appointment", "Non-exclusive engagement as an independent partner. No employment, agency or partnership. No authority to sign, accept money or bind SGK. SGK charges no joining, registration or renewal fee, and you must not pay anyone for appointment."],
  ["3. Term", "Starts on acceptance, valid for the agreed years, renewable in writing, earlier termination under Clause 16."],
  ["4. Your responsibilities", "Introduce genuine opportunities in good faith; register every lead first; get consent before sharing contact details; use only SGK-approved material; work through the relationship manager; attend reviews; report changes and conflicts; follow the law."],
  ["5. SGK's responsibilities", "Issue Growth Partner ID and induction; confirm or decline lead registrations within 2 working days; provide approved material and support; report lead status; pay commission; handle personal data under Clause 12. All commercial terms are decided by SGK alone."],
  ["6. Program procedure", "Application, screening and meeting, verification, approval and onboarding, lead registration, evaluation and closure, commission. A Registered Lead stays valid for the agreed months. The first confirmed registration gets credit. No commission on leads already known to SGK."],
  ["7. Commission and payment", "Commission only on Closed Deals from Registered Leads, per Annexure A. Paid by bank transfer to your own account. TDS under Section 194H; GST invoice if GST-registered. SGK may recover commission if a deal is cancelled, reversed or based on false information within the agreed days. Revised rates apply only to leads registered after notice."],
  ["8. Financial conduct", "SGK collects no money from partners or investors. Investors pay directly to the landowner or concerned party. You must not collect, hold or transfer money or accept fees or gifts without written consent, and must not promise price, return, assured income, buyback, approval or timeline unless SGK confirms in writing."],
  ["9. Code of conduct", "Act honestly; comply with RERA, FEMA, PMLA, Income Tax Act and DPDP Act; no bribes or undue influence; obtain any required real estate agent licence; follow SGK's written policies."],
  ["10. Use of name", "Describe yourself only as an \"SGK Growth Partner\" with your ID. No brochures, ads, websites, social pages or visiting cards using SGK's name or logo without written approval."],
  ["11. Confidentiality", "Keep Confidential Information secret during the term and for the agreed years after; return or destroy SGK material on exit."],
  ["12. Privacy and data protection", "You consent to SGK processing your identity, contact, address, professional, reference and bank details, and to background checks. Data is shared only with staff, the verification agency, advisors and authorities, and never sold. Retained for the term plus the agreed years. You may request access, correction or deletion, or withdraw consent. You confirm any third-party data you share is shared with that person's consent."],
  ["13. Non-circumvention and non-solicitation", "Do not bypass SGK to deal with investors, landowners or partners introduced under the Program, during the term and the agreed months after. Do not solicit SGK employees or Growth Partners to leave."],
  ["14. Conflict of interest", "You have disclosed other real estate or investment associations and any relationship with SGK directors or employees, and will disclose new conflicts promptly. Do not take SGK opportunities or Confidential Information elsewhere."],
  ["15. Indemnity", "You indemnify SGK against loss, claim, penalty or expense from your breach, misrepresentation, unauthorised money collection, unauthorised commitment or violation of law."],
  ["16-17. Termination and its effect", "Either side may terminate on the agreed days' written notice. SGK may terminate immediately for breach of Clauses 8 to 14, false information or reputational harm. On convenience termination, commission on earlier registered leads remains payable. On breach termination, unpaid commission is forfeited and paid commission on affected deals may be recovered."],
  ["18. Disputes and governing law", "Good-faith talks for 30 days, then a sole arbitrator under the Arbitration and Conciliation Act, 1996, seated in Bengaluru, in English. Indian law; Bengaluru courts have exclusive jurisdiction subject to arbitration."],
  ["19-20. Notices and general", "Notices in writing to the addresses given. These Terms with Annexures, your application and your bank details are the entire agreement. Amendments in writing, except SGK's revisions to the Commission Schedule and policies. No assignment without SGK's consent."],
];

export const NDA: Array<[string, string]> = [
  ["1. Confidential Information", "All information in any form disclosed by or for SGK, including land parcels, survey numbers, title documents, landowners, JD/JV proposals, project plans, costs, pricing, margins, investor and landowner details, financial information, commission structures, and any notes you prepare containing these."],
  ["2. Your obligations", "Hold it in strict confidence and use it only to identify, introduce and facilitate opportunities for SGK. Do not photograph, record, forward or reproduce it beyond what is needed. Do not post it on social media or messaging groups. Protect it with reasonable care. Tell SGK immediately of any unauthorised use or disclosure."],
  ["3. Permitted disclosure", "Only to prospective investors, landowners or partners approved by SGK in writing, and only for the Purpose. You are responsible for anyone you disclose to."],
  ["4. Exclusions", "Information that is public (without your breach), already lawfully known to you, lawfully received from a free third party, or independently developed, as shown by written evidence."],
  ["5-6. Legal disclosure, return and destruction", "If the law requires disclosure, give SGK prompt written notice and disclose only what is required. Within 7 days of request or end of engagement, return or permanently delete everything, including on phones, computers, email and cloud, and confirm in writing."],
  ["7-8. Ownership, no warranty, personal data", "Information remains SGK's property. It is provided as is. Process personal data of investors and landowners only for the Purpose, keep it secure and follow the DPDP Act, 2023."],
  ["9. Non-circumvention", "Do not use Confidential Information to bypass SGK or deal with any investor, landowner or partner introduced to or by SGK, during the engagement and for the agreed months after. Do not solicit SGK staff or partners."],
  ["10-11. Term and remedies", "Applies during the engagement and for the agreed years after; trade secrets and personal data stay protected as long as they remain confidential or protected by law. SGK may seek injunction and specific performance, and you indemnify SGK for losses from breach. A breach is also a breach of the Terms and Conditions of Engagement."],
  ["12-13. Law and general", "Indian law; sole arbitrator in Bengaluru under the Arbitration and Conciliation Act, 1996; SGK may seek urgent interim relief from Bengaluru courts. If this NDA and the Terms and Conditions of Engagement conflict on confidentiality, the provision more protective of SGK prevails."],
];

export const DECLARATIONS = {
  bankDeclaration:
    'I declare that the account is in my own name and the details are true, and that SGK will pay commission only to this account by bank transfer, as full discharge of its obligation.',
  termsAccepted:
    'I have read and understood these Terms and Conditions of Engagement and accept them voluntarily, without coercion or inducement.',
  ndaAccepted:
    'I have read and understood this Non-Disclosure Agreement and accept it voluntarily, without coercion or inducement.',
  declaration: 'I hereby declare that all the information given above is true and correct.',
} as const;

export const NOMINEE_RELATIONS = ['Spouse', 'Father', 'Mother', 'Son', 'Daughter', 'Brother', 'Sister', 'Other'];
