import type { InstitutionAvailabilityStatus } from '../types/admin.ts';

export interface PayoutCountryOption {
  code: 'KE' | 'UG' | 'TZ' | 'RW' | 'NG';
  name: string;
  currency: 'KES' | 'UGX' | 'TZS' | 'RWF' | 'NGN';
  dialCode: string;
  paystackTransferSupported: boolean;
  flagLabel: string;
}

export interface PayoutInstitutionCatalogEntry {
  institutionId: string;
  name: string;
  shortName: string;
  countryCode: string;
  supportedCountries: string[];
  category: 'mobile_money' | 'bank' | 'aggregator' | 'crypto';
  gatewayId:
    | 'daraja_b2c'
    | 'airtel_money'
    | 'mtn_momo'
    | 'paystack'
    | 'mixx_by_yas'
    | 'bank_aggregator'
    | 'binance_payout';
  defaultCurrency: string;
  logoUrl?: string;
  supportedPaymentMethods?: string[];
  requiresBankName: boolean;
  requiresBankCode: boolean;
  requiresBranchCode: boolean;
  requiresPhone: boolean;
  requiresAccountNumber: boolean;
  requiresPaybillOrTill: boolean;
  accountHint: string;
  identifierRegex: RegExp;
  identifierPattern?: string;
  identifierExample: string;
  supportsAccountVerification: boolean;
  brandPrimary: string;
  brandAccent: string;
  minAmountKes: number;
  maxAmountKes: number;
  feePercent: number;
  fixedFeeKes: number;
  processingEta: string;
  description: string;
  blockedReason?: string;
  isCustom?: boolean;
}

export const PAYOUT_COUNTRIES: PayoutCountryOption[] = [
  { code: 'KE', name: 'Kenya', currency: 'KES', dialCode: '+254', paystackTransferSupported: true, flagLabel: 'KE' },
  { code: 'UG', name: 'Uganda', currency: 'UGX', dialCode: '+256', paystackTransferSupported: false, flagLabel: 'UG' },
  { code: 'TZ', name: 'Tanzania', currency: 'TZS', dialCode: '+255', paystackTransferSupported: false, flagLabel: 'TZ' },
  { code: 'RW', name: 'Rwanda', currency: 'RWF', dialCode: '+250', paystackTransferSupported: false, flagLabel: 'RW' },
  { code: 'NG', name: 'Nigeria', currency: 'NGN', dialCode: '+234', paystackTransferSupported: true, flagLabel: 'NG' },
];

export const PAYOUT_INSTITUTIONS_CATALOG: PayoutInstitutionCatalogEntry[] = [
  {
    institutionId: 'ke_mpesa',
    name: 'Safaricom M-Pesa',
    shortName: 'M-Pesa',
    countryCode: 'KE',
    supportedCountries: ['KE'],
    category: 'mobile_money',
    gatewayId: 'daraja_b2c',
    defaultCurrency: 'KES',
    requiresBankName: false,
    requiresBankCode: false,
    requiresBranchCode: false,
    requiresPhone: true,
    requiresAccountNumber: false,
    requiresPaybillOrTill: false,
    accountHint: 'Safaricom Kenya M-Pesa registered mobile number (2547XXXXXXXX or 07XXXXXXXX)',
    identifierRegex: /^(?:\+?254|0)(?:7\d{8}|1\d{8})$/,
    identifierExample: '0712345678',
    supportsAccountVerification: false,
    brandPrimary: '#00A651',
    brandAccent: '#E62E2D',
    minAmountKes: 100,
    maxAmountKes: 250000,
    feePercent: 1.0,
    fixedFeeKes: 15,
    processingEta: 'Instant to 5 mins after payout execution',
    description: 'Direct Safaricom Daraja B2C disbursement to registered Kenyan M-Pesa wallets.',
  },
  {
    institutionId: 'ke_airtel_money',
    name: 'Airtel Money Kenya',
    shortName: 'Airtel Money',
    countryCode: 'KE',
    supportedCountries: ['KE'],
    category: 'mobile_money',
    gatewayId: 'airtel_money',
    defaultCurrency: 'KES',
    requiresBankName: false,
    requiresBankCode: false,
    requiresBranchCode: false,
    requiresPhone: true,
    requiresAccountNumber: false,
    requiresPaybillOrTill: false,
    accountHint: 'Airtel Money Kenya registered mobile number (073/078/010 or 254...)',
    identifierRegex: /^(?:\+?254|0)(?:7\d{8}|1\d{8})$/,
    identifierExample: '0733123456',
    supportsAccountVerification: true,
    brandPrimary: '#E40000',
    brandAccent: '#FFFFFF',
    minAmountKes: 100,
    maxAmountKes: 150000,
    feePercent: 1.0,
    fixedFeeKes: 15,
    processingEta: 'Instant to 10 mins after payout execution',
    description: 'Airtel Africa Disbursements API payout to verified Airtel Money Kenya wallets.',
  },
  {
    institutionId: 'ke_equity_bank',
    name: 'Equity Bank Kenya',
    shortName: 'Equity Bank',
    countryCode: 'KE',
    supportedCountries: ['KE'],
    category: 'bank',
    gatewayId: 'bank_aggregator',
    defaultCurrency: 'KES',
    requiresBankName: true,
    requiresBankCode: true,
    requiresBranchCode: true,
    requiresPhone: false,
    requiresAccountNumber: true,
    requiresPaybillOrTill: false,
    accountHint: 'Equity Bank Kenya 13-digit account number (e.g. 0120XXXXXXXXX)',
    identifierRegex: /^\d{10,16}$/,
    identifierExample: '0120198432100',
    supportsAccountVerification: false,
    brandPrimary: '#8C2318',
    brandAccent: '#D99B26',
    minAmountKes: 500,
    maxAmountKes: 1000000,
    feePercent: 0.5,
    fixedFeeKes: 50,
    processingEta: 'Same day (PesaLink / EFT)',
    description: 'Kenyan bank transfer settlement to Equity Bank accounts.',
  },
  {
    institutionId: 'ke_kcb_bank',
    name: 'KCB Bank Kenya',
    shortName: 'KCB Bank',
    countryCode: 'KE',
    supportedCountries: ['KE'],
    category: 'bank',
    gatewayId: 'bank_aggregator',
    defaultCurrency: 'KES',
    requiresBankName: true,
    requiresBankCode: true,
    requiresBranchCode: true,
    requiresPhone: false,
    requiresAccountNumber: true,
    requiresPaybillOrTill: false,
    accountHint: 'KCB Bank Kenya account number (10–14 digits)',
    identifierRegex: /^\d{10,16}$/,
    identifierExample: '1102938475',
    supportsAccountVerification: false,
    brandPrimary: '#006838',
    brandAccent: '#8DC63F',
    minAmountKes: 500,
    maxAmountKes: 1000000,
    feePercent: 0.5,
    fixedFeeKes: 50,
    processingEta: 'Same day (PesaLink / EFT)',
    description: 'Kenyan bank transfer settlement to KCB Bank accounts.',
  },
  {
    institutionId: 'ug_mtn_momo',
    name: 'MTN Mobile Money Uganda',
    shortName: 'MTN MoMo',
    countryCode: 'UG',
    supportedCountries: ['UG'],
    category: 'mobile_money',
    gatewayId: 'mtn_momo',
    defaultCurrency: 'UGX',
    requiresBankName: false,
    requiresBankCode: false,
    requiresBranchCode: false,
    requiresPhone: true,
    requiresAccountNumber: false,
    requiresPaybillOrTill: false,
    accountHint: 'MTN Uganda MoMo number (+25677/78/76...)',
    identifierRegex: /^(?:\+?256|0)7[678]\d{7}$/,
    identifierExample: '256772123456',
    supportsAccountVerification: true,
    brandPrimary: '#FFCC00',
    brandAccent: '#003A5D',
    minAmountKes: 200,
    maxAmountKes: 250000,
    feePercent: 1.5,
    fixedFeeKes: 25,
    processingEta: '5 to 15 mins after payout execution',
    description: 'MTN Mobile Money Disbursements API payout for Uganda wallets.',
  },
  {
    institutionId: 'ug_airtel_money',
    name: 'Airtel Money Uganda',
    shortName: 'Airtel Money UG',
    countryCode: 'UG',
    supportedCountries: ['UG'],
    category: 'mobile_money',
    gatewayId: 'airtel_money',
    defaultCurrency: 'UGX',
    requiresBankName: false,
    requiresBankCode: false,
    requiresBranchCode: false,
    requiresPhone: true,
    requiresAccountNumber: false,
    requiresPaybillOrTill: false,
    accountHint: 'Airtel Money Uganda number (+25670/75/74...)',
    identifierRegex: /^(?:\+?256|0)7[045]\d{7}$/,
    identifierExample: '256752123456',
    supportsAccountVerification: true,
    brandPrimary: '#E40000',
    brandAccent: '#FFFFFF',
    minAmountKes: 200,
    maxAmountKes: 250000,
    feePercent: 1.5,
    fixedFeeKes: 25,
    processingEta: '5 to 15 mins after payout execution',
    description: 'Airtel Africa Disbursements API payout for Uganda wallets.',
  },
  {
    institutionId: 'ug_bank_transfer',
    name: 'Ugandan Bank Transfers (Stanbic / Centenary / Absa)',
    shortName: 'Uganda Banks',
    countryCode: 'UG',
    supportedCountries: ['UG'],
    category: 'bank',
    gatewayId: 'bank_aggregator',
    defaultCurrency: 'UGX',
    requiresBankName: true,
    requiresBankCode: true,
    requiresBranchCode: true,
    requiresPhone: false,
    requiresAccountNumber: true,
    requiresPaybillOrTill: false,
    accountHint: 'Ugandan commercial bank account number + bank & branch code',
    identifierRegex: /^\d{8,18}$/,
    identifierExample: '9030012345678',
    supportsAccountVerification: false,
    brandPrimary: '#0B3C75',
    brandAccent: '#1265C8',
    minAmountKes: 1000,
    maxAmountKes: 1000000,
    feePercent: 1.0,
    fixedFeeKes: 75,
    processingEta: '1 business day',
    description: 'Domestic commercial bank transfer to Ugandan bank accounts.',
  },
  {
    institutionId: 'tz_mpesa',
    name: 'M-Pesa Tanzania (Vodacom)',
    shortName: 'M-Pesa TZ',
    countryCode: 'TZ',
    supportedCountries: ['TZ'],
    category: 'mobile_money',
    gatewayId: 'daraja_b2c',
    defaultCurrency: 'TZS',
    requiresBankName: false,
    requiresBankCode: false,
    requiresBranchCode: false,
    requiresPhone: true,
    requiresAccountNumber: false,
    requiresPaybillOrTill: false,
    accountHint: 'Vodacom M-Pesa Tanzania number (+25574/75/76...)',
    identifierRegex: /^(?:\+?255|0)[67]\d{8}$/,
    identifierExample: '255754123456',
    supportsAccountVerification: false,
    brandPrimary: '#E60000',
    brandAccent: '#00A651',
    minAmountKes: 200,
    maxAmountKes: 250000,
    feePercent: 1.5,
    fixedFeeKes: 25,
    processingEta: '5 to 15 mins after payout execution',
    description: 'Vodacom M-Pesa Tanzania mobile wallet disbursement.',
  },
  {
    institutionId: 'tz_airtel_money',
    name: 'Airtel Money Tanzania',
    shortName: 'Airtel Money TZ',
    countryCode: 'TZ',
    supportedCountries: ['TZ'],
    category: 'mobile_money',
    gatewayId: 'airtel_money',
    defaultCurrency: 'TZS',
    requiresBankName: false,
    requiresBankCode: false,
    requiresBranchCode: false,
    requiresPhone: true,
    requiresAccountNumber: false,
    requiresPaybillOrTill: false,
    accountHint: 'Airtel Money Tanzania number (+25568/69/78...)',
    identifierRegex: /^(?:\+?255|0)[67]\d{8}$/,
    identifierExample: '255784123456',
    supportsAccountVerification: true,
    brandPrimary: '#E40000',
    brandAccent: '#FFFFFF',
    minAmountKes: 200,
    maxAmountKes: 250000,
    feePercent: 1.5,
    fixedFeeKes: 25,
    processingEta: '5 to 15 mins after payout execution',
    description: 'Airtel Africa Disbursements API payout for Tanzania wallets.',
  },
  {
    institutionId: 'tz_mixx_by_yas',
    name: 'Mixx by Yas (Tigo Pesa)',
    shortName: 'Mixx by Yas',
    countryCode: 'TZ',
    supportedCountries: ['TZ'],
    category: 'mobile_money',
    gatewayId: 'mixx_by_yas',
    defaultCurrency: 'TZS',
    requiresBankName: false,
    requiresBankCode: false,
    requiresBranchCode: false,
    requiresPhone: true,
    requiresAccountNumber: false,
    requiresPaybillOrTill: false,
    accountHint: 'Mixx by Yas Tanzania number (+25565/67/71...)',
    identifierRegex: /^(?:\+?255|0)[67]\d{8}$/,
    identifierExample: '255713123456',
    supportsAccountVerification: false,
    brandPrimary: '#0033A1',
    brandAccent: '#FFD100',
    minAmountKes: 200,
    maxAmountKes: 250000,
    feePercent: 1.5,
    fixedFeeKes: 25,
    processingEta: '5 to 15 mins after payout execution',
    description: 'Mixx by Yas (Tanzania) mobile wallet disbursement.',
  },
  {
    institutionId: 'tz_bank_transfer',
    name: 'Tanzanian Bank Transfers (CRDB / NMB / NBC)',
    shortName: 'Tanzania Banks',
    countryCode: 'TZ',
    supportedCountries: ['TZ'],
    category: 'bank',
    gatewayId: 'bank_aggregator',
    defaultCurrency: 'TZS',
    requiresBankName: true,
    requiresBankCode: true,
    requiresBranchCode: true,
    requiresPhone: false,
    requiresAccountNumber: true,
    requiresPaybillOrTill: false,
    accountHint: 'Tanzanian bank account number + BIC/Bank code',
    identifierRegex: /^\d{8,18}$/,
    identifierExample: '0150123456700',
    supportsAccountVerification: false,
    brandPrimary: '#0D5C3E',
    brandAccent: '#F59E0B',
    minAmountKes: 1000,
    maxAmountKes: 1000000,
    feePercent: 1.0,
    fixedFeeKes: 75,
    processingEta: '1 business day',
    description: 'Domestic commercial bank settlement to Tanzanian accounts.',
  },
  {
    institutionId: 'rw_mtn_momo',
    name: 'MTN Mobile Money Rwanda',
    shortName: 'MTN MoMo RW',
    countryCode: 'RW',
    supportedCountries: ['RW'],
    category: 'mobile_money',
    gatewayId: 'mtn_momo',
    defaultCurrency: 'RWF',
    requiresBankName: false,
    requiresBankCode: false,
    requiresBranchCode: false,
    requiresPhone: true,
    requiresAccountNumber: false,
    requiresPaybillOrTill: false,
    accountHint: 'MTN Rwanda MoMo number (+25078/79...)',
    identifierRegex: /^(?:\+?250|0)7[89]\d{7}$/,
    identifierExample: '250788123456',
    supportsAccountVerification: true,
    brandPrimary: '#FFCC00',
    brandAccent: '#003A5D',
    minAmountKes: 200,
    maxAmountKes: 250000,
    feePercent: 1.5,
    fixedFeeKes: 25,
    processingEta: '5 to 15 mins after payout execution',
    description: 'MTN Mobile Money Disbursements API payout for Rwanda wallets.',
  },
  {
    institutionId: 'rw_airtel_money',
    name: 'Airtel Money Rwanda',
    shortName: 'Airtel Money RW',
    countryCode: 'RW',
    supportedCountries: ['RW'],
    category: 'mobile_money',
    gatewayId: 'airtel_money',
    defaultCurrency: 'RWF',
    requiresBankName: false,
    requiresBankCode: false,
    requiresBranchCode: false,
    requiresPhone: true,
    requiresAccountNumber: false,
    requiresPaybillOrTill: false,
    accountHint: 'Airtel Money Rwanda number (+25072/73...)',
    identifierRegex: /^(?:\+?250|0)7[23]\d{7}$/,
    identifierExample: '250732123456',
    supportsAccountVerification: true,
    brandPrimary: '#E40000',
    brandAccent: '#FFFFFF',
    minAmountKes: 200,
    maxAmountKes: 250000,
    feePercent: 1.5,
    fixedFeeKes: 25,
    processingEta: '5 to 15 mins after payout execution',
    description: 'Airtel Africa Disbursements API payout for Rwanda wallets.',
  },
  {
    institutionId: 'rw_bank_transfer',
    name: 'Rwandan Bank Transfers (Bank of Kigali / I&M / Equity RW)',
    shortName: 'Rwanda Banks',
    countryCode: 'RW',
    supportedCountries: ['RW'],
    category: 'bank',
    gatewayId: 'bank_aggregator',
    defaultCurrency: 'RWF',
    requiresBankName: true,
    requiresBankCode: true,
    requiresBranchCode: false,
    requiresPhone: false,
    requiresAccountNumber: true,
    requiresPaybillOrTill: false,
    accountHint: 'Rwandan commercial bank account number + bank code',
    identifierRegex: /^\d{8,18}$/,
    identifierExample: '00040012345678',
    supportsAccountVerification: false,
    brandPrimary: '#004A8F',
    brandAccent: '#00A99D',
    minAmountKes: 1000,
    maxAmountKes: 1000000,
    feePercent: 1.0,
    fixedFeeKes: 75,
    processingEta: '1 business day',
    description: 'Domestic commercial bank settlement to Rwandan bank accounts.',
  },
  {
    institutionId: 'ng_nip_transfer',
    name: 'Nigerian Bank Transfer (NIP / NUBAN via Paystack)',
    shortName: 'Nigeria NIP',
    countryCode: 'NG',
    supportedCountries: ['NG'],
    category: 'bank',
    gatewayId: 'paystack',
    defaultCurrency: 'NGN',
    requiresBankName: true,
    requiresBankCode: true,
    requiresBranchCode: false,
    requiresPhone: false,
    requiresAccountNumber: true,
    requiresPaybillOrTill: false,
    accountHint: '10-digit NUBAN account number + Nigerian bank code (verified via Paystack)',
    identifierRegex: /^\d{10}$/,
    identifierExample: '0123456789',
    supportsAccountVerification: true,
    brandPrimary: '#0B6E4F',
    brandAccent: '#00C3F7',
    minAmountKes: 500,
    maxAmountKes: 1000000,
    feePercent: 1.2,
    fixedFeeKes: 40,
    processingEta: 'Instant to 10 mins (NIP)',
    description: 'Verified NUBAN bank transfer via Paystack Transfers API for Nigeria.',
  },
  {
    institutionId: 'paystack_payout',
    name: 'Paystack Transfers (Supported Markets Only)',
    shortName: 'Paystack',
    countryCode: 'KE',
    supportedCountries: ['KE', 'NG'],
    category: 'aggregator',
    gatewayId: 'paystack',
    defaultCurrency: 'KES',
    requiresBankName: true,
    requiresBankCode: true,
    requiresBranchCode: false,
    requiresPhone: false,
    requiresAccountNumber: true,
    requiresPaybillOrTill: false,
    accountHint: 'Bank account or M-Pesa bank code supported by Paystack Transfers in Kenya/Nigeria',
    identifierRegex: /^[A-Za-z0-9]{8,18}$/,
    identifierExample: '0123456789',
    supportsAccountVerification: true,
    brandPrimary: '#0BA4DB',
    brandAccent: '#011B33',
    minAmountKes: 250,
    maxAmountKes: 500000,
    feePercent: 1.25,
    fixedFeeKes: 35,
    processingEta: 'Instant to 15 mins after payout execution',
    description: 'Paystack automated Transfer Recipient & outbound Transfer settlement (KE & NG only).',
  },
  {
    institutionId: 'binance_payout',
    name: 'Binance (Restricted Compliance Channel)',
    shortName: 'Binance',
    countryCode: 'GLOBAL',
    supportedCountries: ['KE', 'UG', 'TZ', 'RW', 'NG'],
    category: 'crypto',
    gatewayId: 'binance_payout',
    defaultCurrency: 'USDT',
    requiresBankName: false,
    requiresBankCode: false,
    requiresBranchCode: false,
    requiresPhone: false,
    requiresAccountNumber: true,
    requiresPaybillOrTill: false,
    accountHint: 'Licensed institutional crypto payout approval required',
    identifierRegex: /^[A-Za-z0-9]{6,64}$/,
    identifierExample: 'Disabled pending compliance',
    supportsAccountVerification: false,
    brandPrimary: '#F0B90B',
    brandAccent: '#181A20',
    minAmountKes: 5000,
    maxAmountKes: 500000,
    feePercent: 1.5,
    fixedFeeKes: 100,
    processingEta: 'Unavailable',
    description: 'Strictly disabled unless licensed institutional payout gateway & compliance policy are approved.',
    blockedReason: 'Digital asset payouts require licensed institutional custody & compliance sign-off.',
  },
];

export const INSTITUTION_MAP: Record<string, PayoutInstitutionCatalogEntry> = Object.fromEntries(
  PAYOUT_INSTITUTIONS_CATALOG.map((item) => [item.institutionId, item])
);

export function resolveInstitutionAvailability(params: {
  entry: PayoutInstitutionCatalogEntry;
  countryCode: string;
  gatewayEnabled: boolean;
  gatewayConfigured: boolean;
  gatewayTestPassed: boolean;
  gatewayStatusLabel?: string;
  institutionActive?: boolean;
  withdrawalsPaused?: boolean;
}): {
  status: InstitutionAvailabilityStatus;
  settlementMode: 'automated_gateway' | 'finance_settlement';
  canSelectForWithdrawal: boolean;
  canSaveMethod: boolean;
  reason: string;
} {
  const {
    entry,
    countryCode,
    gatewayEnabled,
    gatewayConfigured,
    gatewayTestPassed,
    gatewayStatusLabel,
    institutionActive = true,
    withdrawalsPaused = false,
  } = params;

  if (entry.institutionId === 'binance_payout') {
    return {
      status: 'not_connected',
      settlementMode: 'finance_settlement',
      canSelectForWithdrawal: false,
      canSaveMethod: false,
      reason: entry.blockedReason || 'Not Connected — crypto payouts disabled pending licensing approval.',
    };
  }

  if (!entry.supportedCountries.includes(countryCode)) {
    return {
      status: 'unsupported_in_country',
      settlementMode: 'finance_settlement',
      canSelectForWithdrawal: false,
      canSaveMethod: false,
      reason: `${entry.name} payouts are not supported in ${countryCode}.`,
    };
  }

  if (!institutionActive) {
    return {
      status: 'temporarily_unavailable',
      settlementMode: 'finance_settlement',
      canSelectForWithdrawal: false,
      canSaveMethod: false,
      reason: `${entry.name} is currently disabled by Finance Administration for new withdrawals.`,
    };
  }

  if (withdrawalsPaused) {
    return {
      status: 'temporarily_unavailable',
      settlementMode: 'finance_settlement',
      canSelectForWithdrawal: false,
      canSaveMethod: true,
      reason: 'Withdrawals are temporarily paused by Finance Administration.',
    };
  }

  const automatedReady =
    gatewayConfigured &&
    gatewayEnabled &&
    gatewayStatusLabel !== 'temporarily_unavailable' &&
    gatewayTestPassed;

  if (automatedReady) {
    return {
      status: 'available',
      settlementMode: 'automated_gateway',
      canSelectForWithdrawal: true,
      canSaveMethod: true,
      reason: 'Connected and available for automated gateway & Finance-verified payouts.',
    };
  }

  return {
    status: 'available',
    settlementMode: 'finance_settlement',
    canSelectForWithdrawal: true,
    canSaveMethod: true,
    reason: 'Available — reviewed and settled by Finance Control (record of transfer reference issued on completion).',
  };
}

export function getSuggestedCountryBanks(countryCode: string): Array<{ name: string; code: string }> {
  switch (countryCode) {
    case 'KE':
      return [
        { name: 'Equity Bank Kenya', code: '068' },
        { name: 'KCB Bank Kenya', code: '001' },
        { name: 'Co-operative Bank of Kenya', code: '011' },
        { name: 'Absa Bank Kenya', code: '003' },
        { name: 'NCBA Bank Kenya', code: '007' },
        { name: 'Standard Chartered Kenya', code: '002' },
        { name: 'Stanbic Bank Kenya', code: '031' },
      ];
    case 'UG':
      return [
        { name: 'Stanbic Bank Uganda', code: '0401' },
        { name: 'Centenary Bank Uganda', code: '1601' },
        { name: 'Absa Bank Uganda', code: '0201' },
        { name: 'dfcu Bank Uganda', code: '0501' },
      ];
    case 'TZ':
      return [
        { name: 'CRDB Bank Tanzania', code: 'CORUTZTZ' },
        { name: 'NMB Bank Tanzania', code: 'NMIBTZTZ' },
        { name: 'NBC Bank Tanzania', code: 'NLCBTZTZ' },
      ];
    case 'RW':
      return [
        { name: 'Bank of Kigali', code: 'BKIGRWRW' },
        { name: 'I&M Bank Rwanda', code: 'IMRWRWRW' },
        { name: 'Equity Bank Rwanda', code: 'EQBLRWRW' },
      ];
    case 'NG':
      return [
        { name: 'Access Bank', code: '044' },
        { name: 'Guaranty Trust Bank (GTBank)', code: '058' },
        { name: 'Zenith Bank', code: '057' },
        { name: 'United Bank for Africa (UBA)', code: '033' },
        { name: 'First Bank of Nigeria', code: '011' },
        { name: 'Kuda Microfinance Bank', code: '50211' },
      ];
    default:
      return [];
  }
}
