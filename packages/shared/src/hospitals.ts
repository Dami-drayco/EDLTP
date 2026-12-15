import { NIGERIA_STATES, stateById } from "./nigeria.js";

// Hospital seed structure keyed by state id. Entries marked demo:false are
// well-known real facilities; every other state gets clearly-labelled demo
// seed listings in its capital until a verified facility list is loaded.
// Distances/availability are never claimed here.
export interface HospitalSeed {
  name: string;
  area: string;
  type: string;
  demo: boolean;
}

const real: Record<string, HospitalSeed[]> = {
  lagos: [
    { name: "Lagos University Teaching Hospital (LUTH)", area: "Idi-Araba, Surulere", type: "Teaching hospital · Emergency", demo: false },
    { name: "Lagos State University Teaching Hospital (LASUTH)", area: "Ikeja", type: "Teaching hospital · Emergency", demo: false },
    { name: "National Orthopaedic Hospital", area: "Igbobi, Yaba", type: "Orthopaedic · Trauma", demo: false },
    { name: "Federal Medical Centre", area: "Ebute Metta", type: "General hospital · Emergency", demo: false },
    { name: "Island Maternity Hospital", area: "Lagos Island", type: "Maternity · Emergency", demo: false },
  ],
  "fct-abuja": [
    { name: "National Hospital Abuja", area: "Central Area, Abuja", type: "National hospital · Emergency", demo: false },
    { name: "Garki Hospital", area: "Garki, Abuja", type: "District hospital · Emergency", demo: false },
    { name: "Wuse District Hospital", area: "Wuse, Abuja", type: "District hospital · Emergency", demo: false },
    { name: "Asokoro District Hospital", area: "Asokoro, Abuja", type: "District hospital · Emergency", demo: false },
    { name: "Maitama District Hospital", area: "Maitama, Abuja", type: "District hospital · Emergency", demo: false },
  ],
  oyo: [{ name: "University College Hospital (UCH)", area: "Ibadan", type: "Teaching hospital · Emergency", demo: false }],
  kano: [{ name: "Aminu Kano Teaching Hospital", area: "Kano", type: "Teaching hospital · Emergency", demo: false }],
  kaduna: [{ name: "Ahmadu Bello University Teaching Hospital", area: "Zaria", type: "Teaching hospital · Emergency", demo: false }],
  enugu: [{ name: "University of Nigeria Teaching Hospital", area: "Ituku-Ozalla, Enugu", type: "Teaching hospital · Emergency", demo: false }],
  rivers: [{ name: "University of Port Harcourt Teaching Hospital", area: "Port Harcourt", type: "Teaching hospital · Emergency", demo: false }],
  edo: [{ name: "University of Benin Teaching Hospital", area: "Benin City", type: "Teaching hospital · Emergency", demo: false }],
  osun: [{ name: "Obafemi Awolowo University Teaching Hospitals", area: "Ile-Ife", type: "Teaching hospital · Emergency", demo: false }],
  plateau: [{ name: "Jos University Teaching Hospital", area: "Jos", type: "Teaching hospital · Emergency", demo: false }],
  borno: [{ name: "University of Maiduguri Teaching Hospital", area: "Maiduguri", type: "Teaching hospital · Emergency", demo: false }],
  sokoto: [{ name: "Usmanu Danfodiyo University Teaching Hospital", area: "Sokoto", type: "Teaching hospital · Emergency", demo: false }],
  bauchi: [{ name: "Abubakar Tafawa Balewa University Teaching Hospital", area: "Bauchi", type: "Teaching hospital · Emergency", demo: false }],
  kwara: [{ name: "University of Ilorin Teaching Hospital", area: "Ilorin", type: "Teaching hospital · Emergency", demo: false }],
  anambra: [{ name: "Nnamdi Azikiwe University Teaching Hospital", area: "Nnewi", type: "Teaching hospital · Emergency", demo: false }],
  delta: [{ name: "Delta State University Teaching Hospital", area: "Oghara", type: "Teaching hospital · Emergency", demo: false }],
  "akwa-ibom": [{ name: "University of Uyo Teaching Hospital", area: "Uyo", type: "Teaching hospital · Emergency", demo: false }],
  "cross-river": [{ name: "University of Calabar Teaching Hospital", area: "Calabar", type: "Teaching hospital · Emergency", demo: false }],
  benue: [{ name: "Benue State University Teaching Hospital", area: "Makurdi", type: "Teaching hospital · Emergency", demo: false }],
};

export function hospitalsForState(stateId: string): HospitalSeed[] {
  const state = stateById(stateId) ?? NIGERIA_STATES.find((s) => s.id === "lagos")!;
  const known = real[state.id] ?? [];
  if (known.length >= 3) return known;
  return [
    ...known,
    {
      name: `${state.name} State Specialist Hospital (demo listing)`,
      area: state.capital,
      type: "Demo seed · verify before relying on it",
      demo: true,
    },
    {
      name: `Federal Medical Centre, ${state.capital} (demo listing)`,
      area: state.capital,
      type: "Demo seed · verify before relying on it",
      demo: true,
    },
    {
      name: `${state.capital} General Hospital (demo listing)`,
      area: state.capital,
      type: "Demo seed · verify before relying on it",
      demo: true,
    },
  ].slice(0, 5);
}

export const HOSPITAL_SEED = Object.fromEntries(
  NIGERIA_STATES.map((state) => [state.id, hospitalsForState(state.id)]),
) as Record<string, HospitalSeed[]>;
