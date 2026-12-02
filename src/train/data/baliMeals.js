import { baliMealNutrition } from './baliMealNutrition.js';

export const BALI_FOOD_PLAN_ID = 'bali_45_day_2026';
const MEAL_DEFINITIONS = [
  { id: 'breakfast', slot: 'breakfast', label: 'Breakfast', title: 'Skyr, oats, honey and banana', mealType: 'Breakfast', calories: 520,
    portions: '300 g natural 0% Skyr · 50 g oats · 15 g honey · 1 banana (about 120 g peeled)' },
  { id: 'lunch', slot: 'lunch', label: 'Lunch', title: 'Chicken, pide bread and salad', mealType: 'Lunch', calories: 600,
    portions: '150 g raw chicken breast or comparable lean meat · 120 g finished pide bread · 10 g butter · about 200 g salad. Include dressing in your totals.' },
  { id: 'pre_training', slot: 'pre_training', label: 'Pre-training · 16:00–16:45', title: 'Whey, banana and Squares bar', mealType: 'Snack', calories: 345,
    portions: '1 whey serving providing 24 g protein, mixed with water · 1 banana · 1 Kellogg’s Squares bar. This is your second banana; the whey is not an extra breakfast scoop.' },
  { id: 'chicken_potatoes', slot: 'dinner', label: 'Dinner · 19:15–20:00', title: 'Chicken, new potatoes and broccoli', mealType: 'Dinner', calories: 785,
    portions: '200 g raw chicken breast · 400 g raw new potatoes · 200 g broccoli · 15 g olive oil in total · 20 g ketchup · 5 g regular mayonnaise' },
  { id: 'bolognese', slot: 'dinner', label: 'Dinner · 19:15–20:00', title: 'Bolognese', mealType: 'Dinner', calories: null, estimate: '750–850 kcal',
    portions: '175 g raw 5%-fat beef mince · 90 g dry pasta · 200 g passata · about 200 g onion, carrot or mushrooms · 5 g olive oil · 10 g Parmesan. For a batch, use the proportion you eat.' },
  { id: 'sausages_potato', slot: 'dinner', label: 'Dinner · 19:15–20:00', title: 'Chicken sausages and jacket potato', mealType: 'Dinner', calories: null, estimate: 'Check your sausage label',
    portions: '200 g chicken sausages · 400 g raw jacket potato · 200 g vegetables · 100 g baked beans. Use your sausage label and include any measured topping; the supplied plan aims for a 750–850 kcal dinner.' },
  { id: 'snacks', slot: 'snacks', label: 'Other snacks and coffee milk', title: 'Chocolate, nuts, apple and milk', mealType: 'Snack', calories: 385,
    portions: '20 g Lindt 70% chocolate · 20 g unsalted nuts · 1 apple · about 150 ml semi-skimmed milk across the whole day, including coffees' },
];
export const BALI_MEALS = MEAL_DEFINITIONS.map(meal => ({ ...meal, ...baliMealNutrition(meal.id) }));
export function baliMealPrefill(meal, saved) {
  // A partial personal template must not be mixed with another portion's estimates.
  const nutrition = saved || meal;
  return {
    values: Object.fromEntries(['calories', 'protein', 'carbs', 'fat'].map(key => [key, String(nutrition[key] ?? '')])),
    portions: saved?.servingText ?? meal.portions,
    estimated: !saved,
  };
}
export const BALI_DINNERS = BALI_MEALS.filter(meal => meal.slot === 'dinner');
export function baliMealsForDay(dinnerId = 'chicken_potatoes') {
  const dinner = BALI_DINNERS.find(meal => meal.id === dinnerId) || BALI_DINNERS[0];
  return BALI_MEALS.filter(meal => meal.slot !== 'dinner' || meal.id === dinner.id);
}
export function localMealDate(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
}
export function isBaliMealDate(date) {
  return /^\d{4}-\d{2}-\d{2}$/.test(date) && date >= '2026-09-16' && date <= '2026-10-30' && localMealDate(new Date(`${date}T12:00:00`)) === date;
}
export function validateBaliMealTotals(values) {
  const totals = {};
  for (const key of ['calories', 'protein', 'carbs', 'fat']) {
    if (String(values[key] ?? '').trim() === '' || values[key] == null || !Number.isFinite(Number(values[key])) || Number(values[key]) < 0) {
      throw new Error('Enter calories, protein, carbohydrate and fat from your products or recipe. Use 0 only when the value is zero.');
    }
    totals[key] = Number(values[key]);
  }
  if (totals.calories <= 0) throw new Error('Enter calories greater than zero.');
  return totals;
}

// Include editable values as well as the revision so legacy editors are detected.
export function baliMealRevision(meal) {
  if (!meal) return null;
  return JSON.stringify([meal.revision || 0, meal.updatedAt?.seconds ?? meal.updatedAt ?? null, meal.updatedAt?.nanoseconds ?? null,
    meal.title, meal.calories, meal.protein, meal.carbs, meal.fat, meal.servingText, meal.notes]);
}
