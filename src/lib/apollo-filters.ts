// Apollo people-search filter values, shared by the server and the search form.
export const SENIORITIES = ["owner", "founder", "c_suite", "partner", "vp", "head", "director", "manager", "senior", "entry", "intern"] as const;
export const EMPLOYEE_RANGES = ["1,10", "11,50", "51,200", "201,500", "501,1000", "1001,5000", "5001,10000", "10001,1000000"] as const;
export const EMAIL_STATUSES = ["verified", "unverified", "likely to engage", "unavailable"] as const;

export type PeopleFilters = {
  titles: string[];
  similarTitles: boolean;
  seniorities: (typeof SENIORITIES)[number][];
  personLocations: string[];
  companyLocations: string[];
  employeeRanges: (typeof EMPLOYEE_RANGES)[number][];
  revenueMin: number | null;
  revenueMax: number | null;
  industries: string[];
  keywords: string;
  technologies: string[];
  domains: string[];
  excludeDomains: string[];
  emailStatuses: (typeof EMAIL_STATUSES)[number][];
};
