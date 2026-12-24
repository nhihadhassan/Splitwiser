import type { ExpenseCategory } from "../types";
import { foldText } from "./text";

export const CATEGORIES = [
  "flights",
  "lodging",
  "car-rental",
  "transit",
  "food",
  "drinks",
  "sightseeing",
  "activities",
  "shopping",
  "gas",
  "groceries",
  "other",
] as const satisfies readonly ExpenseCategory[];

export type SelectableExpenseCategory = (typeof CATEGORIES)[number];

export const CATEGORY_META: Record<ExpenseCategory, { label: string; icon: ExpenseCategory }> = {
  flights: { label: "Flights", icon: "flights" },
  lodging: { label: "Lodging", icon: "lodging" },
  "car-rental": { label: "Car rental", icon: "car-rental" },
  transit: { label: "Transit", icon: "transit" },
  food: { label: "Food", icon: "food" },
  drinks: { label: "Drinks", icon: "drinks" },
  sightseeing: { label: "Sightseeing", icon: "sightseeing" },
  activities: { label: "Activities", icon: "activities" },
  shopping: { label: "Shopping", icon: "shopping" },
  gas: { label: "Gas", icon: "gas" },
  groceries: { label: "Groceries", icon: "groceries" },
  other: { label: "Other", icon: "other" },
  general: { label: "Other", icon: "other" },
  rent: { label: "Lodging", icon: "lodging" },
  utilities: { label: "Other", icon: "other" },
  transport: { label: "Transit", icon: "transit" },
  travel: { label: "Lodging", icon: "lodging" },
  entertainment: { label: "Activities", icon: "activities" },
  medical: { label: "Other", icon: "other" },
};

const has = (text: string, pattern: RegExp) => pattern.test(text.toLowerCase());

export function normalizeExpenseCategory(
  category: ExpenseCategory,
  description = "",
): SelectableExpenseCategory {
  const text = description.trim();
  if (has(text, /\b(gas|fuel|petrol|shell|esso|petro-canada)\b/)) return "gas";
  if (has(text, /\b(car rental|rental car|hertz|avis|enterprise|budget car)\b/)) return "car-rental";
  if (has(text, /\b(flight|airline|airlines|air ticket|airport ticket)\b/)) return "flights";
  if (has(text, /\b(hostel|hotel|airbnb|lodging|accommodation|guesthouse|motel)\b/)) return "lodging";
  if (category === "food" && has(text, /\b(drink|drinks|bar|beer|wine|coffee|espresso|sangria|cocktail|juice)\b/)) return "drinks";
  if (category === "entertainment" && has(text, /\b(museum|monument|castle|cathedral|monastery|tour|walking|sightseeing|oceanario|aquarium)\b/)) return "sightseeing";

  const aliases: Record<ExpenseCategory, SelectableExpenseCategory> = {
    flights: "flights",
    lodging: "lodging",
    "car-rental": "car-rental",
    transit: "transit",
    food: "food",
    drinks: "drinks",
    sightseeing: "sightseeing",
    activities: "activities",
    shopping: "shopping",
    gas: "gas",
    groceries: "groceries",
    other: "other",
    general: "other",
    rent: "lodging",
    utilities: "other",
    transport: "transit",
    travel: "lodging",
    entertainment: "activities",
    medical: "other",
  };
  return aliases[category] ?? "other";
}

/** Everyday words in English and Portuguese, without accents. The first match wins. */
const GUESSES: Array<[SelectableExpenseCategory, RegExp]> = [
  ["groceries", /\b(grocer(y|ies)|supermarket|supermercado|mercado|mercadinho|feira)\b/],
  ["gas", /\b(gasolina|combustivel)\b/],
  ["transit", /\b(uber|taxi|cab|metro|subway|bus|onibus|train|trem|ferry|balsa|barca|van|transfer|99 ?pop|parking|estacionamento|pedagio|toll)\b/],
  ["flights", /\b(flights?|voos?|passagem aerea|baggage|bagagem)\b/],
  ["lodging", /\b(pousada|hospedagem|apartment|apartamento)\b/],
  ["food", /\b(dinner|lunch|breakfast|brunch|supper|snacks?|restaurante?|pizza|burgers?|hamburguer|sushi|ice cream|food|jantar|almoco|cafe da manha|lanche|comida|churrasc(o|aria)|feijoada|moqueca|acai|sorvete|pastel|padaria|bakery)\b/],
  ["drinks", /\b(drinks?|beers?|wine|cocktails?|coffee|bar|pub|juice|bebidas?|cervejas?|chopp?|caipirinhas?|vinho|cafe|sucos?|agua de coco|coconuts?|water|agua)\b/],
  ["sightseeing", /\b(museum|museu|cristo|corcovado|tour|passeio|cable car|bondinho|monument|castle|cathedral|aquarium)\b/],
  ["activities", /\b(tickets?|ingressos?|surf|class|aula|kayaks?|boat|barco|dive|mergulho|show|concert|club|festa|party|match|jogo|football|futebol)\b/],
  ["shopping", /\b(souvenirs?|clothes|roupas?|sunscreen|protetor|shopping|farmacia|pharmacy|havaianas|gifts?|presentes?)\b/],
];

/** A starting category for a new cost. The person can change it. */
export function guessCategory(description: string): SelectableExpenseCategory {
  const known = normalizeExpenseCategory("other", description);
  if (known !== "other") return known;
  const text = foldText(description);
  return GUESSES.find(([, words]) => words.test(text))?.[0] ?? "other";
}
