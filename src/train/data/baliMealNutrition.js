// Per 100 g edible food. Sources checked 17 September 2026. CoFID 2021, OGL v3.
// Preserve published energy separately from macros; sum unrounded values before rounding.
const FOODS = {
  "oats": {
    "name": "Porridge oats, unfortified",
    "source": "https://www.gov.uk/government/publications/composition-of-foods-integrated-dataset-cofid",
    "foodCode": "11-788",
    "per100": {
      "calories": 381.0,
      "protein": 10.9,
      "carbs": 70.7,
      "fat": 8.1
    }
  },
  "honey": {
    "name": "Honey",
    "source": "https://www.gov.uk/government/publications/composition-of-foods-integrated-dataset-cofid",
    "foodCode": "17-050",
    "per100": {
      "calories": 288.0,
      "protein": 0.4,
      "carbs": 76.4,
      "fat": 0.0
    }
  },
  "banana": {
    "name": "Bananas, flesh only",
    "source": "https://www.gov.uk/government/publications/composition-of-foods-integrated-dataset-cofid",
    "foodCode": "14-318",
    "per100": {
      "calories": 81.0,
      "protein": 1.2,
      "carbs": 20.3,
      "fat": 0.1
    }
  },
  "chicken": {
    "name": "Chicken, light meat, raw",
    "source": "https://www.gov.uk/government/publications/composition-of-foods-integrated-dataset-cofid",
    "foodCode": "18-290",
    "per100": {
      "calories": 106.0,
      "protein": 24.0,
      "carbs": 0.0,
      "fat": 1.1
    }
  },
  "bread": {
    "name": "Bread, pitta, white",
    "source": "https://www.gov.uk/government/publications/composition-of-foods-integrated-dataset-cofid",
    "foodCode": "11-974",
    "per100": {
      "calories": 255.0,
      "protein": 9.1,
      "carbs": 55.1,
      "fat": 1.3
    }
  },
  "butter": {
    "name": "Butter, salted",
    "source": "https://www.gov.uk/government/publications/composition-of-foods-integrated-dataset-cofid",
    "foodCode": "17-685",
    "per100": {
      "calories": 744.0,
      "protein": 0.6,
      "carbs": 0.6,
      "fat": 82.2
    }
  },
  "tomato": {
    "name": "Tomatoes, standard, raw",
    "source": "https://www.gov.uk/government/publications/composition-of-foods-integrated-dataset-cofid",
    "foodCode": "13-517",
    "per100": {
      "calories": 14.0,
      "protein": 0.5,
      "carbs": 3.0,
      "fat": 0.1
    }
  },
  "cucumber": {
    "name": "Cucumber, raw, flesh and skin",
    "source": "https://www.gov.uk/government/publications/composition-of-foods-integrated-dataset-cofid",
    "foodCode": "13-523",
    "per100": {
      "calories": 14.0,
      "protein": 1.0,
      "carbs": 1.2,
      "fat": 0.6
    }
  },
  "lettuce": {
    "name": "Lettuce, average, raw",
    "source": "https://www.gov.uk/government/publications/composition-of-foods-integrated-dataset-cofid",
    "foodCode": "13-520",
    "per100": {
      "calories": 11.0,
      "protein": 1.2,
      "carbs": 1.4,
      "fat": 0.1
    }
  },
  "newPotato": {
    "name": "Potatoes, new and salad, flesh only, raw",
    "source": "https://www.gov.uk/government/publications/composition-of-foods-integrated-dataset-cofid",
    "foodCode": "13-618",
    "per100": {
      "calories": 68.0,
      "protein": 1.7,
      "carbs": 16.1,
      "fat": 0.1
    }
  },
  "potato": {
    "name": "Potatoes, old, raw, flesh only",
    "source": "https://www.gov.uk/government/publications/composition-of-foods-integrated-dataset-cofid",
    "foodCode": "13-489",
    "per100": {
      "calories": 82.0,
      "protein": 1.9,
      "carbs": 19.6,
      "fat": 0.1
    }
  },
  "broccoli": {
    "name": "Broccoli, green, raw",
    "source": "https://www.gov.uk/government/publications/composition-of-foods-integrated-dataset-cofid",
    "foodCode": "13-502",
    "per100": {
      "calories": 34.0,
      "protein": 4.3,
      "carbs": 3.2,
      "fat": 0.6
    }
  },
  "oil": {
    "name": "Oil, olive",
    "source": "https://www.gov.uk/government/publications/composition-of-foods-integrated-dataset-cofid",
    "foodCode": "17-038",
    "per100": {
      "calories": 899.0,
      "protein": 0,
      "carbs": 0.0,
      "fat": 99.9
    }
  },
  "ketchup": {
    "name": "Tomato ketchup",
    "source": "https://www.gov.uk/government/publications/composition-of-foods-integrated-dataset-cofid",
    "foodCode": "17-709",
    "per100": {
      "calories": 115.0,
      "protein": 1.6,
      "carbs": 28.6,
      "fat": 0.1
    }
  },
  "mayo": {
    "name": "Mayonnaise, standard, retail",
    "source": "https://www.gov.uk/government/publications/composition-of-foods-integrated-dataset-cofid",
    "foodCode": "17-654",
    "per100": {
      "calories": 686.0,
      "protein": 1.1,
      "carbs": 2.4,
      "fat": 74.8
    }
  },
  "pasta": {
    "name": "Pasta, white, dried, raw",
    "source": "https://www.gov.uk/government/publications/composition-of-foods-integrated-dataset-cofid",
    "foodCode": "11-716",
    "per100": {
      "calories": 343.0,
      "protein": 11.3,
      "carbs": 75.6,
      "fat": 1.6
    }
  },
  "onion": {
    "name": "Onions, raw",
    "source": "https://www.gov.uk/government/publications/composition-of-foods-integrated-dataset-cofid",
    "foodCode": "13-499",
    "per100": {
      "calories": 35.0,
      "protein": 1.0,
      "carbs": 8.0,
      "fat": 0.1
    }
  },
  "carrot": {
    "name": "Carrots, old, raw",
    "source": "https://www.gov.uk/government/publications/composition-of-foods-integrated-dataset-cofid",
    "foodCode": "13-496",
    "per100": {
      "calories": 34.0,
      "protein": 0.5,
      "carbs": 7.7,
      "fat": 0.4
    }
  },
  "mushroom": {
    "name": "Mushrooms, white, raw",
    "source": "https://www.gov.uk/government/publications/composition-of-foods-integrated-dataset-cofid",
    "foodCode": "13-505",
    "per100": {
      "calories": 7.0,
      "protein": 1.0,
      "carbs": 0.3,
      "fat": 0.2
    }
  },
  "parmesan": {
    "name": "Cheese, Parmesan, fresh",
    "source": "https://www.gov.uk/government/publications/composition-of-foods-integrated-dataset-cofid",
    "foodCode": "12-526",
    "per100": {
      "calories": 415.0,
      "protein": 36.2,
      "carbs": 0.9,
      "fat": 29.7
    }
  },
  "beans": {
    "name": "Baked beans, canned in tomato sauce",
    "source": "https://www.gov.uk/government/publications/composition-of-foods-integrated-dataset-cofid",
    "foodCode": "13-532",
    "per100": {
      "calories": 81.0,
      "protein": 5.0,
      "carbs": 15.0,
      "fat": 0.5
    }
  },
  "nuts": {
    "name": "Nuts, mixed",
    "source": "https://www.gov.uk/government/publications/composition-of-foods-integrated-dataset-cofid",
    "foodCode": "14-880",
    "per100": {
      "calories": 581.0,
      "protein": 23.8,
      "carbs": 11.6,
      "fat": 49.1
    }
  },
  "apple": {
    "name": "Apples, eating, raw, flesh and skin",
    "source": "https://www.gov.uk/government/publications/composition-of-foods-integrated-dataset-cofid",
    "foodCode": "14-319",
    "per100": {
      "calories": 51.0,
      "protein": 0.6,
      "carbs": 11.6,
      "fat": 0.5
    }
  },
  "milk": {
    "name": "Milk, semi-skimmed, pasteurised, average",
    "source": "https://www.gov.uk/government/publications/composition-of-foods-integrated-dataset-cofid",
    "foodCode": "12-313",
    "per100": {
      "calories": 46.0,
      "protein": 3.5,
      "carbs": 4.7,
      "fat": 1.7
    }
  },
  "skyr": {
    "name": "Arla natural Skyr",
    "source": "https://www.arlafoods.co.uk/brands/arla-skyr/natural-1kg/",
    "per100": {
      "calories": 61,
      "protein": 10,
      "carbs": 4,
      "fat": 0.2
    }
  },
  "whey": {
    "name": "ON Gold Standard Banana Cream",
    "source": "https://www.optimumnutrition.com/en-gb/products/gold-standard-100-whey-protein-powder-eu?variant=52929398866187",
    "per100": {
      "calories": 373,
      "protein": 79,
      "carbs": 5.2,
      "fat": 4
    }
  },
  "squares": {
    "name": "Kellogg’s Squares marshmallow",
    "source": "https://www.tesco.com/shop/en-GB/products/250202649",
    "per100": {
      "calories": 426,
      "protein": 3,
      "carbs": 76,
      "fat": 12
    }
  },
  "chocolate": {
    "name": "Lindt Excellence 70%",
    "source": "https://www.tesco.com/shop/en-GB/products/259301725",
    "per100": {
      "calories": 566,
      "protein": 9.5,
      "carbs": 34,
      "fat": 41
    }
  },
  "sausages": {
    "name": "HECK Chicken Italia, grilled",
    "source": "https://www.heckfood.co.uk/products/chicken-italia",
    "per100": {
      "calories": 118,
      "protein": 19,
      "carbs": 3.4,
      "fat": 2.7
    }
  },
  "beef": {
    "name": "Tesco 5% beef mince, raw",
    "source": "https://www.tesco.com/shop/en-GB/products/282470731",
    "per100": {
      "calories": 132,
      "protein": 21.9,
      "carbs": 0,
      "fat": 4.9
    }
  },
  "passata": {
    "name": "Tesco Finest traditional passata",
    "source": "https://www.tesco.com/shop/en-GB/products/278584435",
    "per100": {
      "calories": 29,
      "protein": 1.5,
      "carbs": 4.4,
      "fat": 0.2
    }
  }
};
const RECIPES = {
  breakfast: [['skyr',300],['oats',50],['honey',15],['banana',120]],
  lunch: [['chicken',150],['bread',120],['butter',10],['tomato',100],['cucumber',50],['lettuce',50]],
  pre_training: [['whey',30],['banana',120],['squares',28]],
  chicken_potatoes: [['chicken',200],['newPotato',400],['broccoli',200],['oil',15],['ketchup',20],['mayo',5]],
  bolognese: [['beef',175],['pasta',90],['passata',200],['onion',100],['carrot',50],['mushroom',50],['oil',5],['parmesan',10]],
  sausages_potato: [['sausages',200],['potato',400],['broccoli',100],['carrot',100],['beans',100]],
  snacks: [['chocolate',20],['nuts',20],['apple',150],['milk',150]],
};
const NOTES = {
  breakfast: 'Assumes Arla natural Skyr, plain oats and a 120 g peeled banana.',
  lunch: 'Assumes raw skinless chicken; white pitta is a proxy for your pide recipe. Salad: 100 g tomato, 50 g cucumber and 50 g lettuce. Includes butter; add dressing separately.',
  pre_training: 'Assumes 30 g ON Gold Standard Banana Cream whey with water, a 120 g peeled banana and one 28 g marshmallow Squares bar. Change totals for your flavour or brand.',
  chicken_potatoes: 'Chicken and potatoes are weighed raw. Includes all 15 g oil, ketchup and regular mayonnaise; no additional cooking oil.',
  bolognese: 'Assumes Tesco 5% raw mince and traditional passata, dry pasta, 100 g onion, 50 g carrot and 50 g mushrooms. Includes oil and Parmesan.',
  sausages_potato: 'Assumes 200 g grilled HECK Chicken Italia sausages, 400 g raw potato, 100 g broccoli, 100 g carrot and 100 g baked beans. Adjust for raw sausage weight or another brand; toppings and added oil are extra.',
  snacks: 'Assumes Lindt 70%, unsalted mixed nuts, a 150 g edible apple and 150 ml semi-skimmed milk (approximated as 150 g).',
};
export function baliMealNutrition(id) {
  const ingredients = RECIPES[id].map(([key, grams]) => ({ ...FOODS[key], grams }));
  const totals = Object.fromEntries(['calories', 'protein', 'carbs', 'fat'].map(key => {
    const total = ingredients.reduce((sum, item) => sum + item.per100[key] * item.grams / 100, 0);
    return [key, key === 'calories' ? Math.round(total) : Math.round(total * 10) / 10];
  }));
  return { ...totals, ingredients, nutritionEstimated: true, estimateNote: NOTES[id] };
}
