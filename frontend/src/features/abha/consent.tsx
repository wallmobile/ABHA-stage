'use client';

/**
 * Aadhaar enrolment consent. The declaration wording is NHA's published consent language, with the word
 * "government" removed as required for private entities. Do not reword it. A government hospital must show
 * the unmodified text.
 */
/**
 * CRT_ABHA_102: ABDM's terms and conditions for ABHA enrolment, word for word, with nothing cut. The `consent`
 * block of enrol/byAadhaar (code abha-enrollment, version 1.4) records agreement to exactly this text.
 */
export const TERMS_AND_CONDITIONS = 'I, hereby declare that I am voluntarily sharing my Aadhaar number and demographic information issued by UIDAI, with National Health Authority (NHA) for the sole purpose of creation of ABHA number. I understand that my ABHA number can be used and shared for purposes as may be notified by ABDM from time to time including provision of healthcare services. Further, I am aware that my personal identifiable information (Name, Address, Age, Date of Birth, Gender and Photograph) may be made available to the entities working in the National Digital Health Ecosystem (NDHE) which inter alia includes stakeholders and entities such as healthcare professionals (e.g. doctors), facilities (e.g. hospitals, laboratories) and data fiduciaries (e.g. health programmes), which are registered with or linked to the Ayushman Bharat Digital Mission (ABDM), and various processes there under. I authorize NHA to use my Aadhaar number for performing Aadhaar based authentication with UIDAI as per the provisions of the Aadhaar (Targeted Delivery of Financial and other Subsidies, Benefits and Services) Act, 2016 for the aforesaid purpose. I understand that UIDAI will share my e-KYC details, or response of “Yes” with NHA upon successful authentication. I have been duly informed about the option of using other IDs apart from Aadhaar; however, I consciously choose to use Aadhaar number for the purpose of availing benefits across the NDHE. I am aware that my personal identifiable information excluding Aadhaar number / VID number can be used and shared for purposes as mentioned above. I reserve the right to revoke the given consent at any point of time as per provisions of Aadhaar Act and Regulations.';

export const DECLARATIONS = [
  ['aadhaarSharing', 'I am voluntarily sharing my Aadhaar Number / Virtual ID issued by the Unique Identification Authority of India (“UIDAI”), and my demographic information for the purpose of creating an Ayushman Bharat Health Account number (“ABHA number”) and Ayushman Bharat Health Account address (“ABHA Address”). I authorize NHA to use my Aadhaar number / Virtual ID for performing Aadhaar based authentication with UIDAI as per the provisions of the Aadhaar (Targeted Delivery of Financial and other Subsidies, Benefits and Services) Act, 2016 for the aforesaid purpose. I understand that UIDAI will share my e-KYC details, or response of “Yes” with NHA upon successful authentication.'],
  ['recordLinking', 'I consent to usage of my ABHA address and ABHA number for linking of my legacy (past) health records and those which will be generated during this encounter.'],
  ['recordSharing', 'I authorize the sharing of all my health records with healthcare provider(s) for the purpose of providing healthcare services to me during this encounter.'],
  ['anonymisedUse', 'I consent to the anonymization and subsequent use of my health records for public health purposes.'],
] as const;

const OTHER_DOCUMENT = 'I intend to create Ayushman Bharat Health Account Number (“ABHA number”) and Ayushman Bharat Health Account address (“ABHA Address”) using document other than Aadhaar. (Click here to proceed further)';

export type ConsentKey = 'termsAccepted' | (typeof DECLARATIONS)[number][0] | 'workerConfirmed' | 'beneficiaryConfirmed';
export type ConsentState = Record<ConsentKey, boolean>;
export const EMPTY_CONSENT: ConsentState = {
  termsAccepted: false, aadhaarSharing: false, recordLinking: false, recordSharing: false, anonymisedUse: false, workerConfirmed: false, beneficiaryConfirmed: false,
};

export function ConsentForm({ value, onChange, workerName, beneficiaryName }: {
  value: ConsentState;
  onChange: (v: ConsentState) => void;
  workerName: string;
  beneficiaryName: string;
}) {
  const box = (key: ConsentKey, text: string) => (
    <label key={key} className="flex items-start gap-2">
      <input type="checkbox" className="mt-1" checked={value[key]} onChange={(e) => onChange({ ...value, [key]: e.target.checked })} />
      <span>{text}</span>
    </label>
  );
  return (
    <div className="space-y-3">
      <section aria-labelledby="abhaTerms" className="rounded-lg border border-line p-4 text-sm">
        <h3 id="abhaTerms" className="font-medium">Terms and Conditions</h3>
        <p className="mt-2 max-h-48 overflow-y-auto text-muted">{TERMS_AND_CONDITIONS}</p>
        <div className="mt-3 font-medium">{box('termsAccepted', 'I agree to the terms and conditions above')}</div>
      </section>
      <fieldset className="max-h-80 space-y-3 overflow-y-auto rounded-lg border border-line p-4 text-sm">
        <legend className="px-1 font-medium">I hereby declare that:</legend>
        {box(...DECLARATIONS[0])}
        <label className="flex items-start gap-2 text-muted">
          <input type="checkbox" className="mt-1" disabled checked={false} readOnly />
          <span>{OTHER_DOCUMENT} <em>Not available in this system.</em></span>
        </label>
        {DECLARATIONS.slice(1).map(([k, t]) => box(k, t))}
        <div className="space-y-2 border-t border-line pt-3">
          {box('workerConfirmed', `I, ${workerName}, confirm that I have duly informed and explained the beneficiary of the contents of consent for aforementioned purposes.`)}
          {box('beneficiaryConfirmed', `I, ${beneficiaryName || 'the beneficiary'}, have been explained about the consent as stated above and hereby provide my consent for the aforementioned purposes.`)}
        </div>
      </fieldset>
    </div>
  );
}
