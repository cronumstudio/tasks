/**
 * Catalog of everyday supermarket products, in five languages.
 *
 * It lets a freshly made shopping list suggest things from day one: without it
 * the suggestions come only from what someone typed before, so the first weeks
 * help with nothing.
 *
 * Products are sown into the list's history with zero uses, so what is really
 * bought always shows ahead of the catalog and each one can be forgotten like
 * any other suggestion.
 *
 * One structure, every language: each category has an `id`, an icon, a colour
 * and, per language (en, es, fr, de, it), its `names`, its `aliases` and its
 * `products`. The products of a category are the same set in all five
 * languages (written as rows below, one product per row in the order
 * en · es · fr · de · it, so a missing translation cannot happen). English is the
 * base; the Spanish text is what the catalog has always said, verbatim.
 *
 * Aliases are what makes this fit lists that are already set up: a category is
 * looked up by name, ignoring accents and case, and if the person calls it
 * "Greengrocer" instead of "Fruit & vegetables" the products go there instead
 * of creating a repeated one. Only categories without an equivalent are
 * created. The lookup considers the names and aliases of ALL the languages, so
 * someone who switches language later does not get every section twice:
 * `matchCategories` is the function to use (its own language is tried first).
 *
 * `onlyIfExists` marks the categories that must never be created: sections of
 * one particular shop or of a very personal way of shopping (Decor, Pharmacy,
 * Diet…). If someone already has them they get filled; if not, they never
 * appear.
 *
 * French titles and names write "oe" where the ligature œ would go ("Oeufs",
 * "Boeuf"): that is how people type it, and the suggestions are searched by
 * what is typed. `norm()` (text-utils.js) spells œ, æ and ß out as oe, ae and
 * ss before it strips the accents, so a name typed with or without the
 * ligature is the same name.
 */
import { norm, itemKey } from './text-utils.js';

/** The languages of the catalog, in the order the product rows are written. */
const LANGS = ['en', 'es', 'fr', 'de', 'it'];

const SOURCE = [
  {
    id: 'produce',
    icon: '🥬',
    color: '#3aab5c',
    names: { en: 'Fruit & vegetables', es: 'Frutas y verduras', fr: 'Fruits et légumes', de: 'Obst und Gemüse', it: 'Frutta e verdura' },
    aliases: {
      en: ['produce', 'fruit', 'fruits', 'vegetables', 'veg', 'veggies', 'greengrocer', 'fruit and veg', 'fruit and vegetables', 'fruit & veg'],
      es: ['fruteria', 'frutas', 'verduras', 'verduleria'],
      fr: ['primeur', 'fruits', 'légumes', 'fruits & légumes', 'fruiterie'],
      de: ['obst', 'gemüse', 'obst & gemüse', 'früchte', 'gemüsehändler'],
      it: ['ortofrutta', 'frutta', 'verdura', 'frutta e verdura', 'fruttivendolo'],
    },
    products: [
      ['Apples', 'Manzanas', 'Pommes', 'Äpfel', 'Mele'],
      ['Pears', 'Peras', 'Poires', 'Birnen', 'Pere'],
      ['Bananas', 'Plátanos', 'Bananes', 'Bananen', 'Banane'],
      ['Oranges', 'Naranjas', 'Oranges', 'Orangen', 'Arance'],
      ['Mandarins', 'Mandarinas', 'Mandarines', 'Mandarinen', 'Mandarini'],
      ['Lemons', 'Limones', 'Citrons', 'Zitronen', 'Limoni'],
      ['Strawberries', 'Fresas', 'Fraises', 'Erdbeeren', 'Fragole'],
      ['Grapes', 'Uvas', 'Raisins', 'Weintrauben', 'Uva'],
      ['Watermelon', 'Sandía', 'Pastèque', 'Wassermelone', 'Anguria'],
      ['Melon', 'Melón', 'Melon', 'Melone', 'Melone'],
      ['Kiwis', 'Kiwis', 'Kiwis', 'Kiwis', 'Kiwi'],
      ['Pineapple', 'Piña', 'Ananas', 'Ananas', 'Ananas'],
      ['Avocados', 'Aguacates', 'Avocats', 'Avocados', 'Avocado'],
      ['Tomatoes', 'Tomates', 'Tomates', 'Tomaten', 'Pomodori'],
      ['Onions', 'Cebollas', 'Oignons', 'Zwiebeln', 'Cipolle'],
      ['Garlic', 'Ajos', 'Ail', 'Knoblauch', 'Aglio'],
      ['Potatoes', 'Patatas', 'Pommes de terre', 'Kartoffeln', 'Patate'],
      ['Carrots', 'Zanahorias', 'Carottes', 'Karotten', 'Carote'],
      ['Bell peppers', 'Pimientos', 'Poivrons', 'Paprika', 'Peperoni'],
      ['Cucumbers', 'Pepinos', 'Concombres', 'Gurken', 'Cetrioli'],
      ['Zucchini', 'Calabacines', 'Courgettes', 'Zucchini', 'Zucchine'],
      ['Eggplants', 'Berenjenas', 'Aubergines', 'Auberginen', 'Melanzane'],
      ['Lettuce', 'Lechuga', 'Salade verte', 'Kopfsalat', 'Lattuga'],
      ['Spinach', 'Espinacas', 'Épinards', 'Spinat', 'Spinaci'],
      ['Broccoli', 'Brócoli', 'Brocoli', 'Brokkoli', 'Broccoli'],
      ['Mushrooms', 'Champiñones', 'Champignons', 'Champignons', 'Funghi'],
      ['Leeks', 'Puerros', 'Poireaux', 'Lauch', 'Porri'],
      ['Green beans', 'Judías verdes', 'Haricots verts', 'Grüne Bohnen', 'Fagiolini'],
      ['Pumpkin', 'Calabaza', 'Courge', 'Kürbis', 'Zucca'],
      ['Celery', 'Apio', 'Céleri branche', 'Stangensellerie', 'Sedano'],
      ['Radishes', 'Rábanos', 'Radis', 'Radieschen', 'Ravanelli'],
    ],
  },
  {
    id: 'dairy',
    icon: '🥛',
    color: '#2564cf',
    names: { en: 'Dairy & eggs', es: 'Lácteos y huevos', fr: 'Produits laitiers et œufs', de: 'Milchprodukte und Eier', it: 'Latticini e uova' },
    aliases: {
      en: ['dairy', 'eggs', 'milk', 'dairy and eggs', 'dairy products'],
      es: ['lacteos', 'lacteria', 'huevos'],
      fr: ['produits laitiers', 'laitages', 'laitier', 'oeufs', 'crèmerie'],
      de: ['milchprodukte', 'eier', 'molkerei', 'milch', 'milch & eier'],
      it: ['latticini', 'uova', 'latte', 'caseificio', 'latticini e uova'],
    },
    products: [
      ['Milk', 'Leche', 'Lait', 'Milch', 'Latte'],
      ['Whole milk', 'Leche entera', 'Lait entier', 'Vollmilch', 'Latte intero'],
      ['Skim milk', 'Leche desnatada', 'Lait écrémé', 'Magermilch', 'Latte scremato'],
      ['Lactose-free milk', 'Leche sin lactosa', 'Lait sans lactose', 'Laktosefreie Milch', 'Latte senza lattosio'],
      ['Eggs', 'Huevos', 'Oeufs', 'Eier', 'Uova'],
      ['Yogurt', 'Yogures', 'Yaourts', 'Joghurt', 'Yogurt'],
      ['Plain yogurt', 'Yogur natural', 'Yaourt nature', 'Naturjoghurt', 'Yogurt bianco'],
      ['Flavored yogurt', 'Yogur de sabores', 'Yaourt aromatisé', 'Fruchtjoghurt', 'Yogurt alla frutta'],
      ['Greek yogurt', 'Yogur griego', 'Yaourt grec', 'Griechischer Joghurt', 'Yogurt greco'],
      ['Cheese', 'Queso', 'Fromage', 'Käse', 'Formaggio'],
      ['Grated cheese', 'Queso rallado', 'Fromage râpé', 'Geriebener Käse', 'Formaggio grattugiato'],
      ['Aged cheese', 'Queso curado', 'Fromage affiné', 'Hartkäse', 'Formaggio stagionato'],
      ['Fresh cheese', 'Queso fresco', 'Fromage frais', 'Frischkäse', 'Formaggio fresco'],
      ['Sliced cheese', 'Queso en lonchas', 'Fromage en tranches', 'Käsescheiben', 'Formaggio a fette'],
      ['Butter', 'Mantequilla', 'Beurre', 'Butter', 'Burro'],
      ['Margarine', 'Margarina', 'Margarine', 'Margarine', 'Margarina'],
      ['Cream', 'Nata', 'Crème', 'Sahne', 'Panna'],
      ['Cooking cream', 'Nata para cocinar', 'Crème fraîche', 'Kochsahne', 'Panna da cucina'],
      ['Whipping cream', 'Nata para montar', 'Crème fleurette', 'Schlagsahne', 'Panna da montare'],
      ['Fromage frais', 'Petit suisse', 'Petits-suisses', 'Quark', 'Petit suisse'],
    ],
  },
  {
    id: 'butcher',
    icon: '🥩',
    color: '#c2407c',
    names: { en: 'Meat', es: 'Carnicería', fr: 'Boucherie', de: 'Fleisch', it: 'Macelleria' },
    aliases: {
      en: ['butcher', 'butchery', 'meats', 'poultry', 'meat & poultry'],
      es: ['carne', 'carnes'],
      fr: ['viande', 'viandes', 'boucher', 'volaille'],
      de: ['fleischerei', 'metzgerei', 'metzger', 'fleischtheke', 'geflügel', 'fleisch & geflügel'],
      it: ['carne', 'carni', 'macellaio', 'pollame', 'carne e pollame'],
    },
    products: [
      ['Chicken', 'Pollo', 'Poulet', 'Hähnchen', 'Pollo'],
      ['Beef', 'Ternera', 'Boeuf', 'Rindfleisch', 'Manzo'],
      ['Meat', 'Carne', 'Viande', 'Fleisch', 'Carne'],
      ['Chicken breast', 'Pechuga de pollo', 'Blanc de poulet', 'Hähnchenbrust', 'Petto di pollo'],
      ['Chicken thighs', 'Muslos de pollo', 'Cuisses de poulet', 'Hähnchenschenkel', 'Cosce di pollo'],
      ['Whole chicken', 'Pollo entero', 'Poulet entier', 'Ganzes Hähnchen', 'Pollo intero'],
      ['Ground beef', 'Carne picada de ternera', 'Boeuf haché', 'Rinderhackfleisch', 'Macinato di manzo'],
      ['Mixed ground meat', 'Carne picada mixta', 'Viande hachée mixte', 'Gemischtes Hackfleisch', 'Macinato misto'],
      ['Beef steaks', 'Filetes de ternera', 'Steaks de boeuf', 'Rindersteaks', 'Bistecche di manzo'],
      ['Pork tenderloin', 'Solomillo de cerdo', 'Filet mignon de porc', 'Schweinefilet', 'Filetto di maiale'],
      ['Pork chops', 'Chuletas de cerdo', 'Côtes de porc', 'Schweinekoteletts', 'Braciole di maiale'],
      ['Pork ribs', 'Costillas de cerdo', 'Travers de porc', 'Schweinerippchen', 'Costine di maiale'],
      ['Fresh sausages', 'Salchichas frescas', 'Saucisses fraîches', 'Bratwürste', 'Salsicce fresche'],
      ['Chicken wings', 'Alitas de pollo', 'Ailes de poulet', 'Hähnchenflügel', 'Ali di pollo'],
      ['Rabbit', 'Conejo', 'Lapin', 'Kaninchen', 'Coniglio'],
      ['Chicken liver', 'Hígado de pollo', 'Foies de volaille', 'Hühnerleber', 'Fegatini di pollo'],
    ],
  },
  {
    id: 'fish',
    icon: '🐟',
    color: '#0f8bb2',
    names: { en: 'Fish & seafood', es: 'Pescadería', fr: 'Poissonnerie', de: 'Fisch und Meeresfrüchte', it: 'Pescheria' },
    aliases: {
      en: ['fish', 'seafood', 'fishmonger', 'shellfish', 'fish and seafood'],
      es: ['pescado', 'pescados', 'marisco'],
      fr: ['poisson', 'poissons', 'fruits de mer', 'marée', 'produits de la mer'],
      de: ['fisch', 'fischtheke', 'meeresfrüchte', 'fischhandlung', 'fisch & meeresfrüchte'],
      it: ['pesce', 'pesci', 'frutti di mare', 'pescivendolo', 'pesce e frutti di mare'],
    },
    products: [
      ['Fish', 'Pescado', 'Poisson', 'Fisch', 'Pesce'],
      ['Hake', 'Merluza', 'Merlu', 'Seehecht', 'Nasello'],
      ['Salmon', 'Salmón', 'Saumon', 'Lachs', 'Salmone'],
      ['Shrimp', 'Gambas', 'Crevettes', 'Garnelen', 'Gamberi'],
      ['Fresh tuna', 'Atún fresco', 'Thon frais', 'Frischer Thunfisch', 'Tonno fresco'],
      ['Cod', 'Bacalao', 'Cabillaud', 'Kabeljau', 'Merluzzo'],
      ['Sea bass', 'Lubina', 'Loup de mer', 'Wolfsbarsch', 'Branzino'],
      ['Sea bream', 'Dorada', 'Dorade', 'Dorade', 'Orata'],
      ['Cuttlefish', 'Sepia', 'Seiche', 'Sepia', 'Seppie'],
      ['Mussels', 'Mejillones', 'Moules', 'Miesmuscheln', 'Cozze'],
      ['Squid', 'Calamares', 'Calamars', 'Calamari', 'Calamari'],
      ['Fresh anchovies', 'Boquerones', 'Anchois frais', 'Frische Sardellen', 'Alici fresche'],
    ],
  },
  {
    id: 'deli',
    icon: '🍖',
    color: '#7b61c9',
    names: { en: 'Deli meats', es: 'Charcutería', fr: 'Charcuterie', de: 'Wurst und Aufschnitt', it: 'Salumi' },
    aliases: {
      en: ['deli', 'cold cuts', 'cold meats', 'cured meats', 'charcuterie', 'sausages', 'lunch meat'],
      es: ['embutidos', 'embutido', 'fiambres'],
      fr: ['charcuteries', 'saucissons', 'jambons', 'traiteur', 'viandes froides'],
      de: ['wurst', 'aufschnitt', 'wurstwaren', 'wurst & aufschnitt', 'feinkost'],
      it: ['salumeria', 'affettati', 'insaccati', 'gastronomia', 'salumi e affettati'],
    },
    products: [
      ['Ham', 'Jamón', 'Jambon', 'Schinken', 'Prosciutto'],
      ['Cooked ham', 'Jamón cocido', 'Jambon blanc', 'Kochschinken', 'Prosciutto cotto'],
      ['Serrano ham', 'Jamón serrano', 'Jambon serrano', 'Serrano-Schinken', 'Prosciutto crudo'],
      ['Chorizo', 'Chorizo', 'Chorizo', 'Chorizo', 'Chorizo'],
      ['Salami', 'Salchichón', 'Saucisson', 'Salami', 'Salame'],
      ['Cured pork loin', 'Lomo embutido', 'Coppa', 'Lachsschinken', 'Lonza stagionata'],
      ['Mortadella', 'Mortadela', 'Mortadelle', 'Mortadella', 'Mortadella'],
      ['Bacon', 'Bacon', 'Bacon', 'Bacon', 'Pancetta'],
      ['Fuet', 'Fuet', 'Fuet', 'Fuet', 'Fuet'],
      ['Sliced turkey', 'Pavo en lonchas', 'Dinde en tranches', 'Putenaufschnitt', 'Fesa di tacchino'],
    ],
  },
  {
    id: 'bakery',
    icon: '🥖',
    color: '#4f5bd5',
    names: { en: 'Bakery', es: 'Panadería', fr: 'Boulangerie', de: 'Bäckerei', it: 'Panetteria' },
    aliases: {
      en: ['bread', 'breads', 'pastries', 'pastry', 'bread & bakery', 'bread and bakery'],
      es: ['pan', 'bolleria', 'horno'],
      fr: ['pain', 'viennoiserie', 'viennoiseries', 'boulangerie-pâtisserie'],
      de: ['brot', 'backwaren', 'gebäck', 'brötchen', 'backshop', 'brot & backwaren', 'brot und backwaren'],
      it: ['pane', 'forno', 'panificio', 'prodotti da forno', 'pane e prodotti da forno'],
    },
    products: [
      ['Bread', 'Pan', 'Pain', 'Brot', 'Pane'],
      ['Sliced bread', 'Pan de molde', 'Pain de mie', 'Toastbrot', 'Pan carrè'],
      ['Baguette', 'Baguette', 'Baguette', 'Baguette', 'Baguette'],
      ['Country bread', 'Pan de pueblo', 'Pain de campagne', 'Landbrot', 'Pane casereccio'],
      ['Pastries', 'Bollería', 'Viennoiseries', 'Feingebäck', 'Merendine'],
      ['Croissants', 'Croissants', 'Croissants', 'Croissants', 'Cornetti'],
      ['Muffins', 'Magdalenas', 'Madeleines', 'Muffins', 'Muffin'],
      ['Breadsticks', 'Picos y colines', 'Gressins', 'Grissini', 'Grissini'],
      ['Flour tortillas', 'Tortillas de trigo', 'Tortillas de blé', 'Weizentortillas', 'Tortillas di frumento'],
    ],
  },
  {
    id: 'pastaRice',
    icon: '🍝',
    color: '#8a9a1f',
    names: { en: 'Pasta & rice', es: 'Pasta y arroz', fr: 'Pâtes et riz', de: 'Nudeln und Reis', it: 'Pasta e riso' },
    aliases: {
      en: ['pasta', 'rice', 'pasta and rice', 'grains'],
      es: ['pasta', 'arroz', 'pastas'],
      fr: ['pâtes', 'riz', 'féculents'],
      de: ['nudeln', 'reis', 'pasta', 'nudeln & reis', 'teigwaren'],
      it: ['pasta', 'riso', 'pasta e riso', 'pasta secca'],
    },
    products: [
      ['Rice', 'Arroz', 'Riz', 'Reis', 'Riso'],
      ['Brown rice', 'Arroz integral', 'Riz complet', 'Vollkornreis', 'Riso integrale'],
      ['Pasta', 'Pasta', 'Pâtes', 'Nudeln', 'Pasta'],
      ['Spaghetti', 'Espaguetis', 'Spaghettis', 'Spaghetti', 'Spaghetti'],
      ['Macaroni', 'Macarrones', 'Macaronis', 'Makkaroni', 'Maccheroni'],
      ['Vermicelli', 'Fideos', 'Vermicelles', 'Fadennudeln', 'Vermicelli'],
      ['Lasagna', 'Lasaña', 'Lasagnes', 'Lasagne', 'Lasagne'],
      ['Couscous', 'Cuscús', 'Couscous', 'Couscous', 'Cous cous'],
      ['Quinoa', 'Quinoa', 'Quinoa', 'Quinoa', 'Quinoa'],
    ],
  },
  {
    id: 'seasonings',
    icon: '🧂',
    color: '#8a9a1f',
    names: { en: 'Oils & spices', es: 'Condimentos', fr: 'Huiles et épices', de: 'Öle und Gewürze', it: 'Olio e spezie' },
    aliases: {
      en: ['spices', 'oils', 'seasonings', 'seasoning', 'spices and oils', 'oils and spices', 'cooking oils', 'herbs and spices', 'herbs & spices'],
      es: ['especias', 'aceites', 'condimento'],
      fr: ['épices', 'huiles', 'assaisonnement', 'assaisonnements', 'aromates', 'épices et huiles', 'huiles & épices'],
      de: ['gewürze', 'öle', 'würzmittel', 'öle & gewürze', 'gewürze und öle', 'gewürze & öle'],
      it: ['spezie', 'olio', 'oli', 'condimenti', 'aromi', 'olio e spezie'],
    },
    products: [
      ['Oil', 'Aceite', 'Huile', 'Öl', 'Olio'],
      ['Olive oil', 'Aceite de oliva', "Huile d'olive", 'Olivenöl', "Olio d'oliva"],
      ['Sunflower oil', 'Aceite de girasol', 'Huile de tournesol', 'Sonnenblumenöl', 'Olio di semi di girasole'],
      ['Vinegar', 'Vinagre', 'Vinaigre', 'Essig', 'Aceto'],
      ['Salt', 'Sal', 'Sel', 'Salz', 'Sale'],
      ['Pepper', 'Pimienta', 'Poivre', 'Pfeffer', 'Pepe'],
      ['Paprika', 'Pimentón', 'Paprika', 'Paprikapulver', 'Paprika'],
      ['Mixed spices', 'Especias variadas', 'Épices variées', 'Gewürzmischung', 'Spezie miste'],
      ['Bouillon cubes', 'Caldo en pastillas', 'Bouillon en cubes', 'Brühwürfel', 'Dadi da brodo'],
    ],
  },
  {
    id: 'sauces',
    icon: '🍯',
    color: '#7b61c9',
    names: { en: 'Sauces', es: 'Salsas', fr: 'Sauces', de: 'Saucen', it: 'Salse' },
    aliases: {
      en: ['sauce', 'condiments', 'dressings', 'sauces and condiments', 'condiments & sauces'],
      es: ['salsa'],
      fr: ['sauce', 'condiments', 'sauces et condiments'],
      de: ['sauce', 'soße', 'soßen', 'dips', 'würzsaucen', 'saucen & dips'],
      it: ['salsa', 'sughi', 'sugo', 'salse e condimenti'],
    },
    products: [
      ['Tomato sauce', 'Tomate frito', 'Sauce tomate', 'Tomatensauce', 'Sugo di pomodoro'],
      ['Mayonnaise', 'Mayonesa', 'Mayonnaise', 'Mayonnaise', 'Maionese'],
      ['Ketchup', 'Ketchup', 'Ketchup', 'Ketchup', 'Ketchup'],
      ['Mustard', 'Mostaza', 'Moutarde', 'Senf', 'Senape'],
      ['Aioli', 'Alioli', 'Aïoli', 'Aioli', 'Aioli'],
      ['BBQ sauce', 'Salsa barbacoa', 'Sauce barbecue', 'Barbecuesauce', 'Salsa barbecue'],
    ],
  },
  {
    id: 'canned',
    icon: '🥫',
    color: '#8a9a1f',
    names: { en: 'Canned goods', es: 'Conservas', fr: 'Conserves', de: 'Konserven', it: 'Conserve' },
    aliases: {
      en: ['canned', 'cans', 'tins', 'tinned', 'tinned food', 'canned food'],
      es: ['conserva', 'latas', 'lata'],
      fr: ['conserve', 'boîtes', 'boîtes de conserve'],
      de: ['konserve', 'dosen', 'dose', 'dosenware', 'eingemachtes'],
      it: ['conserva', 'scatolame', 'scatolette', 'lattine', 'cibo in scatola'],
    },
    products: [
      ['Canned beans', 'Alubias en conserva', 'Haricots en conserve', 'Bohnen in der Dose', 'Fagioli in scatola'],
      ['Canned chickpeas', 'Garbanzos en conserva', 'Pois chiches en conserve', 'Kichererbsen in der Dose', 'Ceci in scatola'],
      ['Canned lentils', 'Lentejas en conserva', 'Lentilles en conserve', 'Linsen in der Dose', 'Lenticchie in scatola'],
      ['Tuna', 'Atún', 'Thon', 'Thunfisch', 'Tonno'],
      ['Canned tuna', 'Atún en lata', 'Thon en boîte', 'Thunfisch in der Dose', 'Tonno in scatola'],
      ['Canned corn', 'Maíz en lata', 'Maïs en boîte', 'Mais in der Dose', 'Mais in scatola'],
      ['Olives', 'Aceitunas', 'Olives', 'Oliven', 'Olive'],
      ['Piquillo peppers', 'Pimientos del piquillo', 'Poivrons piquillos', 'Piquillo-Paprika', 'Peperoni piquillo'],
      ['Canned asparagus', 'Espárragos en conserva', 'Asperges en conserve', 'Spargel im Glas', 'Asparagi in scatola'],
      ['Pickled mussels', 'Mejillones en escabeche', "Moules à l'escabèche", 'Eingelegte Muscheln', 'Cozze marinate'],
    ],
  },
  {
    id: 'frozen',
    icon: '🧊',
    color: '#0f8bb2',
    names: { en: 'Frozen', es: 'Congelados', fr: 'Surgelés', de: 'Tiefkühlkost', it: 'Surgelati' },
    aliases: {
      en: ['freezer', 'frozen food', 'frozen foods', 'frozen goods'],
      es: ['congelado', 'congelador'],
      fr: ['surgelé', 'congelés', 'congelé', 'congélateur'],
      de: ['tiefkühl', 'tiefkühlware', 'tk', 'tiefgekühlt', 'tiefkühlprodukte', 'tiefkühltruhe', 'gefrierware'],
      it: ['surgelato', 'congelati', 'congelato', 'freezer', 'surgelati e gelati'],
    },
    products: [
      ['Frozen peas', 'Guisantes congelados', 'Petits pois surgelés', 'Tiefkühlerbsen', 'Piselli surgelati'],
      ['Frozen pizza', 'Pizza congelada', 'Pizza surgelée', 'Tiefkühlpizza', 'Pizza surgelata'],
      ['Ice cream', 'Helado', 'Glace', 'Eiscreme', 'Gelato'],
      ['Frozen vegetables', 'Verduras congeladas', 'Légumes surgelés', 'Tiefkühlgemüse', 'Verdure surgelate'],
      ['Frozen croquettes', 'Croquetas congeladas', 'Croquettes surgelées', 'Tiefkühlkroketten', 'Crocchette surgelate'],
      ['Frozen empanadas', 'Empanadillas congeladas', 'Empanadas surgelées', 'Gefüllte Teigtaschen', 'Empanadas surgelate'],
      ['Frozen fries', 'Patatas fritas congeladas', 'Frites surgelées', 'Tiefkühl-Pommes', 'Patatine fritte surgelate'],
      ['Fish sticks', 'Rebozados de pescado', 'Poisson pané', 'Fischstäbchen', 'Bastoncini di pesce'],
    ],
  },
  {
    id: 'drinks',
    icon: '🥤',
    color: '#7b61c9',
    names: { en: 'Drinks', es: 'Bebidas', fr: 'Boissons', de: 'Getränke', it: 'Bevande' },
    aliases: {
      en: ['drink', 'beverages', 'beverage', 'soft drinks', 'sodas'],
      es: ['bebida', 'refrescos'],
      fr: ['boisson', 'sodas', 'softs'],
      de: ['getränk', 'softdrinks', 'limonaden', 'getränkemarkt'],
      it: ['bevanda', 'bibite', 'bibita', 'analcolici', 'bevande e bibite'],
    },
    products: [
      ['Water', 'Agua', 'Eau', 'Wasser', 'Acqua'],
      ['Mineral water', 'Agua mineral', 'Eau minérale', 'Mineralwasser', 'Acqua minerale'],
      ['Sparkling water', 'Agua con gas', 'Eau gazeuse', 'Sprudelwasser', 'Acqua frizzante'],
      ['Cola', 'Refrescos de cola', 'Soda au cola', 'Cola', 'Cola'],
      ['Orange soda', 'Refrescos de naranja', "Soda à l'orange", 'Orangenlimonade', 'Aranciata'],
      ['Beer', 'Cerveza', 'Bière', 'Bier', 'Birra'],
      ['Wine', 'Vino', 'Vin', 'Wein', 'Vino'],
      ['Red wine', 'Vino tinto', 'Vin rouge', 'Rotwein', 'Vino rosso'],
      ['White wine', 'Vino blanco', 'Vin blanc', 'Weißwein', 'Vino bianco'],
      ['Juice', 'Zumo', 'Jus', 'Saft', 'Succo'],
      ['Orange juice', 'Zumo de naranja', "Jus d'orange", 'Orangensaft', "Succo d'arancia"],
      ['Pineapple juice', 'Zumo de piña', "Jus d'ananas", 'Ananassaft', "Succo d'ananas"],
      ['Sports drink', 'Bebida isotónica', 'Boisson isotonique', 'Isotonisches Getränk', 'Bevanda isotonica'],
      ['Iced tea', 'Té frío', 'Thé glacé', 'Eistee', 'Tè freddo'],
    ],
  },
  {
    id: 'breakfast',
    icon: '☕',
    color: '#4f5bd5',
    names: { en: 'Breakfast', es: 'Desayuno', fr: 'Petit-déjeuner', de: 'Frühstück', it: 'Colazione' },
    aliases: {
      en: ['cereal', 'cereals', 'coffee', 'breakfast foods'],
      es: ['desayunos', 'cafe'],
      fr: ['petit déj', 'café', 'céréales'],
      de: ['frühstücksartikel', 'kaffee', 'müsli', 'cerealien'],
      it: ['prima colazione', 'caffè', 'cereali', 'biscotti'],
    },
    products: [
      ['Coffee', 'Café', 'Café', 'Kaffee', 'Caffè'],
      ['Tea', 'Té', 'Thé', 'Tee', 'Tè'],
      ['Chocolate drink mix', 'Cacao soluble', 'Poudre chocolatée', 'Instant-Kakao', 'Cacao solubile'],
      ['Cereal', 'Cereales', 'Céréales', 'Cerealien', 'Cereali'],
      ['Marie biscuits', 'Galletas maría', 'Petits-beurre', 'Butterkekse', 'Biscotti secchi'],
      ['Cookies', 'Galletas', 'Biscuits', 'Kekse', 'Biscotti'],
      ['Chocolate cookies', 'Galletas con chocolate', 'Biscuits au chocolat', 'Schokokekse', 'Biscotti al cioccolato'],
      ['Jam', 'Mermelada', 'Confiture', 'Marmelade', 'Marmellata'],
      ['Honey', 'Miel', 'Miel', 'Honig', 'Miele'],
      ['Melba toast', 'Tostadas', 'Biscottes', 'Zwieback', 'Fette biscottate'],
      ['Pancakes', 'Tortitas', 'Pancakes', 'Pancakes', 'Pancake'],
      ['Cereal bars', 'Barritas de cereales', 'Barres de céréales', 'Müsliriegel', 'Barrette ai cereali'],
    ],
  },
  {
    id: 'baking',
    icon: '🧁',
    color: '#c2407c',
    names: { en: 'Baking', es: 'Repostería', fr: 'Pâtisserie', de: 'Backzutaten', it: 'Preparati per dolci' },
    aliases: {
      en: ['baking supplies', 'baking ingredients', 'home baking', 'cake decorating'],
      es: ['reposteria', 'pasteleria'],
      fr: ['pâtisserie', 'farine', 'ingrédients de pâtisserie', 'pâtissier'],
      de: ['backen', 'backbedarf', 'zutaten zum backen', 'konditorei', 'tortenzubehör'],
      it: ['pasticceria', 'farina', 'lievito', 'ingredienti per dolci', 'dolci fatti in casa'],
    },
    products: [
      ['Sugar', 'Azúcar', 'Sucre', 'Zucker', 'Zucchero'],
      ['Flour', 'Harina', 'Farine', 'Mehl', 'Farina'],
      ['Yeast', 'Levadura', 'Levure', 'Hefe', 'Lievito'],
      ['Baking chocolate', 'Chocolate para postres', 'Chocolat pâtissier', 'Backschokolade', 'Cioccolato per dolci'],
      ['Cocoa powder', 'Cacao en polvo', 'Cacao en poudre', 'Backkakao', 'Cacao in polvere'],
      ['Flan mix', 'Sobres de flan', 'Préparation pour flan', 'Puddingpulver', 'Preparato per budino'],
      ['Chocolate sprinkles', 'Fideos de chocolate', 'Vermicelles en chocolat', 'Schokostreusel', 'Codette di cioccolato'],
    ],
  },
  {
    id: 'desserts',
    icon: '🍮',
    color: '#c2407c',
    names: { en: 'Desserts', es: 'Postres', fr: 'Desserts', de: 'Desserts', it: 'Dessert' },
    aliases: {
      en: ['dessert', 'puddings', 'pudding'],
      es: ['postre'],
      fr: ['dessert', 'entremets'],
      de: ['dessert', 'nachtisch', 'nachspeisen', 'pudding'],
      it: ['dolci', 'dolce', 'budini', 'budino', 'dolci al cucchiaio'],
    },
    products: [
      ['Flan', 'Flan', 'Flan', 'Karamellpudding', 'Crème caramel'],
      ['Custard', 'Natillas', 'Crème dessert', 'Vanillepudding', 'Budino alla vaniglia'],
      ['Gelatin dessert', 'Gelatina', 'Gelée', 'Götterspeise', 'Gelatina'],
      ['Rice pudding', 'Arroz con leche', 'Riz au lait', 'Milchreis', 'Budino di riso'],
      ['Chocolate mousse', 'Mousse de chocolate', 'Mousse au chocolat', 'Schokomousse', 'Mousse al cioccolato'],
    ],
  },
  {
    id: 'snacks',
    icon: '🍿',
    color: '#7b61c9',
    names: { en: 'Snacks', es: 'Snacks', fr: 'Snacks', de: 'Snacks', it: 'Snack' },
    aliases: {
      en: ['snack', 'appetizers', 'nibbles', 'crisps', 'chips'],
      es: ['snack', 'aperitivos', 'aperitivo'],
      fr: ['snack', 'apéritif', 'chips', 'biscuits apéritifs'],
      de: ['snack', 'knabbereien', 'knabberzeug', 'salzgebäck', 'chips'],
      it: ['snacks', 'stuzzichini', 'aperitivo', 'patatine', 'salatini'],
    },
    products: [
      ['Potato chips', 'Patatas fritas', 'Chips', 'Kartoffelchips', 'Patatine'],
      ['Nachos', 'Nachos', 'Nachos', 'Nachos', 'Nachos'],
      ['Popcorn', 'Palomitas', 'Pop-corn', 'Popcorn', 'Popcorn'],
      ['Corn puffs', 'Gusanitos', 'Soufflés de maïs', 'Erdnussflips', 'Snack di mais'],
    ],
  },
  {
    id: 'nuts',
    icon: '🥜',
    color: '#8a9a1f',
    names: { en: 'Nuts', es: 'Frutos secos', fr: 'Fruits secs', de: 'Nüsse', it: 'Frutta secca' },
    aliases: {
      en: ['dried fruit', 'nuts and dried fruit', 'nuts & dried fruit', 'nuts and seeds', 'trail mix'],
      es: ['frutos', 'secos'],
      fr: ['fruits à coque', 'noix', 'fruits secs et noix', 'oléagineux'],
      de: ['trockenfrüchte', 'nüsse und trockenfrüchte', 'nüsse & trockenfrüchte', 'nüsse und kerne', 'nüsse & kerne', 'studentenfutter'],
      it: ['frutta a guscio', 'noci', 'semi', 'frutta secca e semi'],
    },
    products: [
      ['Mixed nuts', 'Frutos secos variados', 'Fruits secs variés', 'Nussmischung', 'Frutta secca mista'],
      ['Almonds', 'Almendras', 'Amandes', 'Mandeln', 'Mandorle'],
      ['Walnuts', 'Nueces', 'Noix', 'Walnüsse', 'Noci'],
      ['Pistachios', 'Pistachos', 'Pistaches', 'Pistazien', 'Pistacchi'],
      ['Cashews', 'Anacardos', 'Noix de cajou', 'Cashewkerne', 'Anacardi'],
      ['Peanuts', 'Cacahuetes', 'Cacahuètes', 'Erdnüsse', 'Arachidi'],
    ],
  },
  {
    id: 'sweets',
    icon: '🍬',
    color: '#c2407c',
    names: { en: 'Candy', es: 'Golosinas', fr: 'Confiserie', de: 'Süßigkeiten', it: 'Caramelle e dolciumi' },
    aliases: {
      en: ['sweets', 'candies', 'lollies', 'treats'],
      es: ['chuches', 'chucherias', 'dulces'],
      fr: ['bonbons', 'sucreries', 'confiseries', 'friandises'],
      de: ['süßwaren', 'naschereien', 'bonbons', 'süßes', 'schleckereien'],
      it: ['caramelle', 'dolciumi', 'dolcetti', 'golosità', 'confetteria'],
    },
    products: [
      ['Chocolate', 'Chocolate', 'Chocolat', 'Schokolade', 'Cioccolato'],
      ['Candy', 'Chucherías', 'Sucreries', 'Süßigkeiten', 'Dolciumi'],
      ['Chewing gum', 'Chicles', 'Chewing-gums', 'Kaugummis', 'Gomme da masticare'],
      ['Hard candies', 'Caramelos', 'Bonbons', 'Bonbons', 'Caramelle'],
      ['Licorice', 'Regaliz', 'Réglisse', 'Lakritz', 'Liquirizia'],
    ],
  },
  {
    id: 'hygiene',
    icon: '🧼',
    color: '#c2407c',
    names: { en: 'Personal care', es: 'Baño e higiene', fr: 'Hygiène et beauté', de: 'Körperpflege', it: 'Cura della persona' },
    aliases: {
      en: ['toiletries', 'hygiene', 'bathroom', 'bath', 'beauty', 'health and beauty', 'bath and hygiene', 'bath & hygiene', 'perfumery'],
      es: ['baño', 'higiene', 'aseo', 'perfumeria'],
      fr: ['hygiène', 'beauté', 'salle de bain', 'toilette', 'soins', 'parfumerie'],
      de: ['bad', 'badezimmer', 'hygiene', 'kosmetik', 'drogerie', 'pflege', 'bad und hygiene', 'bad & hygiene', 'drogerie & kosmetik'],
      it: ['igiene', 'igiene personale', 'bagno', 'bellezza', 'profumeria', 'cura persona'],
    },
    products: [
      ['Toilet paper', 'Papel higiénico', 'Papier toilette', 'Toilettenpapier', 'Carta igienica'],
      ['Soap', 'Jabón', 'Savon', 'Seife', 'Sapone'],
      ['Shower gel', 'Gel de ducha', 'Gel douche', 'Duschgel', 'Bagnoschiuma'],
      ['Shampoo', 'Champú', 'Shampooing', 'Shampoo', 'Shampoo'],
      ['Conditioner', 'Acondicionador', 'Après-shampooing', 'Spülung', 'Balsamo'],
      ['Toothpaste', 'Pasta de dientes', 'Dentifrice', 'Zahnpasta', 'Dentifricio'],
      ['Toothbrush', 'Cepillo de dientes', 'Brosse à dents', 'Zahnbürste', 'Spazzolino'],
      ['Mouthwash', 'Enjuague bucal', 'Bain de bouche', 'Mundspülung', 'Collutorio'],
      ['Deodorant', 'Desodorante', 'Déodorant', 'Deo', 'Deodorante'],
      ['Razor blades', 'Cuchillas de afeitar', 'Lames de rasoir', 'Rasierklingen', 'Lamette da barba'],
      ['Shaving foam', 'Espuma de afeitar', 'Mousse à raser', 'Rasierschaum', 'Schiuma da barba'],
      ['Sanitary pads', 'Compresas', 'Serviettes hygiéniques', 'Damenbinden', 'Assorbenti'],
      ['Tampons', 'Tampones', 'Tampons', 'Tampons', 'Assorbenti interni'],
      ['Cotton swabs', 'Bastoncillos', 'Cotons-tiges', 'Wattestäbchen', 'Cotton fioc'],
      ['Makeup remover pads', 'Discos desmaquillantes', 'Disques démaquillants', 'Abschminkpads', 'Dischetti struccanti'],
      ['Moisturizer', 'Crema hidratante', 'Crème hydratante', 'Feuchtigkeitscreme', 'Crema idratante'],
      ['Sunscreen', 'Protector solar', 'Crème solaire', 'Sonnencreme', 'Crema solare'],
      ['Cologne', 'Colonia', 'Eau de Cologne', 'Eau de Cologne', 'Acqua di colonia'],
    ],
  },
  {
    id: 'cleaning',
    icon: '🧽',
    color: '#1b6b6b',
    names: { en: 'Cleaning', es: 'Limpieza', fr: 'Entretien', de: 'Reinigungsmittel', it: 'Pulizia casa' },
    aliases: {
      en: ['cleaning supplies', 'laundry', 'housekeeping', 'household cleaning', 'cleaning products'],
      es: ['drogueria', 'hogar'],
      fr: ['ménage', 'nettoyage', 'produits ménagers', 'droguerie', 'lessive'],
      de: ['reinigung', 'putzmittel', 'haushalt', 'haushaltsreiniger', 'putzen', 'wasch- und putzmittel'],
      it: ['pulizia', 'detersivi', 'bucato', 'casa', 'prodotti per la pulizia', 'drogheria'],
    },
    products: [
      ['Bleach', 'Lejía', 'Eau de Javel', 'Bleichmittel', 'Candeggina'],
      ['Laundry detergent', 'Detergente para ropa', 'Lessive', 'Waschmittel', 'Detersivo per bucato'],
      ['Fabric softener', 'Suavizante', 'Adoucissant', 'Weichspüler', 'Ammorbidente'],
      ['Scouring pads', 'Estropajos', 'Éponges à récurer', 'Scheuerschwämme', 'Spugne abrasive'],
      ['Trash bags', 'Bolsas de basura', 'Sacs poubelle', 'Müllbeutel', 'Sacchetti della spazzatura'],
      ['Paper towels', 'Papel de cocina', 'Essuie-tout', 'Küchenrolle', 'Carta da cucina'],
      ['Air freshener', 'Ambientador', 'Désodorisant', 'Lufterfrischer', 'Deodorante per ambienti'],
      ['Glass cleaner', 'Limpiacristales', 'Nettoyant vitres', 'Glasreiniger', 'Detergente vetri'],
      ['Floor cleaner', 'Friegasuelos', 'Nettoyant sols', 'Bodenreiniger', 'Detergente pavimenti'],
      ['Cleaning gloves', 'Guantes de limpieza', 'Gants de ménage', 'Putzhandschuhe', 'Guanti per le pulizie'],
      ['Dish soap', 'Lavavajillas a mano', 'Liquide vaisselle', 'Handspülmittel', 'Detersivo per piatti'],
      ['Dishwasher tablets', 'Pastillas lavavajillas', 'Pastilles lave-vaisselle', 'Spülmaschinentabs', 'Pastiglie per lavastoviglie'],
    ],
  },
  {
    id: 'housewares',
    icon: '🍽️',
    color: '#5a6270',
    names: { en: 'Kitchen supplies', es: 'Menaje', fr: 'Cuisine et jetables', de: 'Küche', it: 'Casalinghi' },
    aliases: {
      en: ['kitchen', 'disposables', 'kitchenware', 'tableware'],
      es: ['cocina', 'desechables'],
      fr: ['cuisine', 'jetables', 'vaisselle jetable', 'arts de la table'],
      de: ['einweg', 'einwegartikel', 'küchenbedarf', 'geschirr', 'küchenartikel'],
      it: ['cucina', 'usa e getta', 'monouso', 'stoviglie', 'articoli per la cucina'],
    },
    products: [
      ['Napkins', 'Servilletas', 'Serviettes en papier', 'Servietten', 'Tovaglioli'],
      ['Plastic cups', 'Vasos de plástico', 'Gobelets en plastique', 'Plastikbecher', 'Bicchieri di plastica'],
      ['Disposable plates', 'Platos desechables', 'Assiettes jetables', 'Einwegteller', 'Piatti usa e getta'],
      ['Plastic wrap', 'Film transparente', 'Film alimentaire', 'Frischhaltefolie', 'Pellicola trasparente'],
      ['Aluminum foil', 'Papel de aluminio', 'Papier aluminium', 'Alufolie', 'Carta stagnola'],
      ['Freezer bags', 'Bolsas de congelación', 'Sacs de congélation', 'Gefrierbeutel', 'Sacchetti freezer'],
    ],
  },
  {
    id: 'bazaar',
    icon: '🛒',
    color: '#5a6270',
    names: { en: 'Household goods', es: 'Bazar', fr: 'Bazar', de: 'Haushaltswaren', it: 'Articoli per la casa' },
    aliases: {
      en: ['bazaar', 'various', 'general goods', 'general merchandise', 'home goods'],
      es: ['varios'],
      fr: ['divers', 'articles ménagers', 'maison et bazar'],
      de: ['bazar', 'diverses', 'verschiedenes', 'allerlei', 'krimskrams'],
      it: ['bazar', 'varie', 'articoli vari', 'oggettistica'],
    },
    products: [
      ['Batteries', 'Pilas', 'Piles', 'Batterien', 'Pile'],
      ['Candles', 'Velas', 'Bougies', 'Kerzen', 'Candele'],
      ['Lighters', 'Mecheros', 'Briquets', 'Feuerzeuge', 'Accendini'],
    ],
  },
  {
    id: 'electrical',
    icon: '💡',
    color: '#4f5bd5',
    names: { en: 'Electrical', es: 'Electricidad', fr: 'Électricité', de: 'Elektro', it: 'Materiale elettrico' },
    aliases: {
      en: ['electric', 'electronics', 'lighting', 'electricity'],
      es: ['electrico', 'luz'],
      fr: ['électrique', 'éclairage', 'lumière'],
      de: ['elektrik', 'elektrisch', 'strom', 'licht', 'beleuchtung'],
      it: ['elettrico', 'elettricità', 'illuminazione', 'luce', 'lampadine'],
    },
    products: [
      ['Light bulbs', 'Bombillas', 'Ampoules', 'Glühbirnen', 'Lampadine'],
      ['Power strips', 'Regletas', 'Multiprises', 'Steckdosenleisten', 'Multiprese'],
    ],
  },
  {
    id: 'pets',
    icon: '🐾',
    color: '#8a9a1f',
    names: { en: 'Pets', es: 'Mascotas', fr: 'Animaux', de: 'Haustiere', it: 'Animali' },
    aliases: {
      en: ['pet', 'animals', 'pet food', 'pet supplies'],
      es: ['mascota', 'animales'],
      fr: ['animal', 'animaux de compagnie', 'chien', 'chat', 'animalerie'],
      de: ['haustier', 'tiere', 'tierbedarf', 'tiernahrung', 'tierfutter'],
      it: ['animale', 'animali domestici', 'cane', 'gatto', 'cibo per animali'],
    },
    products: [
      ['Dog food', 'Comida para perro', 'Nourriture pour chien', 'Hundefutter', 'Cibo per cani'],
      ['Cat food', 'Comida para gato', 'Nourriture pour chat', 'Katzenfutter', 'Cibo per gatti'],
      ['Cat litter', 'Arena para gato', 'Litière pour chat', 'Katzenstreu', 'Lettiera per gatti'],
      ['Pet treats', 'Snacks para mascotas', 'Friandises pour animaux', 'Leckerlis für Haustiere', 'Snack per animali'],
    ],
  },
  {
    id: 'baby',
    icon: '👶',
    color: '#7b61c9',
    names: { en: 'Baby', es: 'Bebé', fr: 'Bébé', de: 'Baby', it: 'Prima infanzia' },
    aliases: {
      en: ['babies', 'infant', 'infants', 'baby care', 'baby products'],
      es: ['bebe', 'infantil'],
      fr: ['enfant', 'puériculture', 'bébés', 'articles bébé'],
      de: ['babys', 'babybedarf', 'babyartikel', 'säugling', 'kleinkind', 'baby und kind'],
      it: ['infanzia', 'bambini', 'neonato', 'neonati', 'bebè'],
    },
    products: [
      ['Diapers', 'Pañales', 'Couches', 'Windeln', 'Pannolini'],
      ['Baby wipes', 'Toallitas húmedas', 'Lingettes bébé', 'Feuchttücher', 'Salviette umidificate'],
      ['Baby food', 'Potitos', 'Petits pots', 'Babygläschen', 'Omogeneizzati'],
      ['Infant formula', 'Leche infantil', 'Lait infantile', 'Babymilch', 'Latte in polvere'],
    ],
  },
  {
    id: 'international',
    icon: '🌍',
    color: '#7b61c9',
    names: { en: 'International', es: 'Internacional', fr: 'International', de: 'International', it: 'Internazionale' },
    aliases: {
      en: ['exotic', 'world', 'world foods', 'ethnic', 'international foods'],
      es: ['exotico', 'mundo'],
      fr: ['exotique', 'monde', 'cuisine du monde', 'produits du monde'],
      de: ['exotisch', 'welt', 'weltküche', 'internationale küche'],
      it: ['etnico', 'esotico', 'cucina etnica', 'prodotti dal mondo', 'mondo'],
    },
    products: [
      ['Soy sauce', 'Salsa de soja', 'Sauce soja', 'Sojasauce', 'Salsa di soia'],
      ['Curry', 'Curry', 'Curry', 'Curry', 'Curry'],
      ['Coconut milk', 'Leche de coco', 'Lait de coco', 'Kokosmilch', 'Latte di cocco'],
      ['Corn tortillas', 'Tortitas de maíz', 'Tortillas de maïs', 'Maistortillas', 'Tortillas di mais'],
    ],
  },
  {
    id: 'chinese',
    icon: '🥡',
    color: '#c2407c',
    names: { en: 'Chinese', es: 'Chino', fr: 'Chinois', de: 'Chinesisch', it: 'Cinese' },
    aliases: {
      en: ['asian', 'asia', 'oriental', 'chinese food', 'asian food', 'china'],
      es: ['asiatico', 'asia'],
      fr: ['asiatique', 'asie', 'cuisine asiatique', 'chine', 'produits asiatiques'],
      de: ['asiatisch', 'asien', 'asia', 'china', 'asialaden'],
      it: ['asiatico', 'asia', 'orientale', 'cucina asiatica', 'cina', 'prodotti asiatici'],
    },
    products: [
      ['Chinese noodles', 'Fideos chinos', 'Nouilles chinoises', 'Chinesische Nudeln', 'Noodles cinesi'],
      ['Sweet and sour sauce', 'Salsa agridulce', 'Sauce aigre-douce', 'Süß-Sauer-Sauce', 'Salsa agrodolce'],
    ],
  },
  {
    id: 'pantry',
    icon: '🥫',
    color: '#8a9a1f',
    names: { en: 'Pantry', es: 'Despensa', fr: 'Épicerie', de: 'Vorräte', it: 'Dispensa' },
    aliases: {
      en: ['dry goods', 'staples', 'basics', 'dry food', 'pantry staples', 'dry'],
      es: ['seco', 'secos', 'basicos'],
      fr: ['épicerie sèche', 'produits secs', 'sec', 'secs', 'basiques', 'garde-manger'],
      de: ['vorratskammer', 'vorratsschrank', 'vorratshaltung', 'grundnahrungsmittel', 'trockenware', 'trockenprodukte', 'basics'],
      it: ['alimentari', 'generi alimentari', 'prodotti secchi', 'legumi secchi'],
    },
    products: [
      ['Dried lentils', 'Lentejas secas', 'Lentilles sèches', 'Trockene Linsen', 'Lenticchie secche'],
      ['Dried chickpeas', 'Garbanzos secos', 'Pois chiches secs', 'Trockene Kichererbsen', 'Ceci secchi'],
      ['Dried beans', 'Alubias secas', 'Haricots secs', 'Trockene Bohnen', 'Fagioli secchi'],
      ['Crushed tomatoes', 'Tomate triturado', 'Tomates concassées', 'Gehackte Tomaten', 'Polpa di pomodoro'],
      ['Breadcrumbs', 'Pan rallado', 'Chapelure', 'Paniermehl', 'Pangrattato'],
      ['Instant mashed potatoes', 'Puré de patata', 'Purée de pommes de terre en flocons', 'Kartoffelpüree', 'Purè in fiocchi'],
      ['Packet soup', 'Sopa de sobre', 'Soupe en sachet', 'Tütensuppe', 'Minestra in busta'],
      ['Condensed milk', 'Leche condensada', 'Lait concentré', 'Kondensmilch', 'Latte condensato'],
    ],
  },
  {
    id: 'fresh',
    icon: '🥗',
    color: '#3aab5c',
    names: { en: 'Chilled', es: 'Frescos', fr: 'Produits frais', de: 'Kühlregal', it: 'Banco frigo' },
    aliases: {
      en: ['fresh', 'refrigerated', 'fridge', 'refrigerated foods', 'chilled foods', 'fresh foods'],
      es: ['refrigerados', 'nevera'],
      fr: ['frais', 'réfrigérés', 'frigo', 'rayon frais'],
      de: ['frische', 'frisch', 'frischeprodukte', 'frischware', 'gekühlt', 'kühlware', 'kühlprodukte'],
      it: ['freschi', 'frigo', 'refrigerati', 'prodotti freschi', 'reparto freschi'],
    },
    products: [
      ['Gazpacho', 'Gazpacho', 'Gaspacho', 'Gazpacho', 'Gazpacho'],
      ['Salmorejo', 'Salmorejo', 'Salmorejo', 'Salmorejo', 'Salmorejo'],
      ['Hummus', 'Hummus', 'Houmous', 'Hummus', 'Hummus'],
      ['Guacamole', 'Guacamole', 'Guacamole', 'Guacamole', 'Guacamole'],
      ['Pizza dough', 'Masa de pizza', 'Pâte à pizza', 'Pizzateig', 'Impasto per pizza'],
      ['Fresh pasta', 'Pasta fresca', 'Pâtes fraîches', 'Frische Pasta', 'Pasta fresca'],
      ['Spanish omelette', 'Tortilla de patatas', 'Tortilla espagnole', 'Spanische Tortilla', 'Tortilla di patate'],
      ['Prepared salad', 'Ensalada preparada', 'Salade composée', 'Fertigsalat', 'Insalata pronta'],
      ['Fresh juice', 'Zumo refrigerado', 'Jus frais', 'Frischsaft', 'Spremuta fresca'],
    ],
  },

  /* --- From here down, only if the list already has the category ---------- */

  {
    id: 'stationery',
    onlyIfExists: true,
    icon: '📎',
    color: '#2564cf',
    names: { en: 'Stationery', es: 'Papelería', fr: 'Papeterie', de: 'Schreibwaren', it: 'Cartoleria' },
    aliases: {
      en: ['office', 'office supplies', 'school supplies', 'stationary'],
      es: ['papeleria', 'oficina'],
      fr: ['bureau', 'fournitures', 'fournitures scolaires', 'fournitures de bureau'],
      de: ['papierwaren', 'büro', 'bürobedarf', 'schulbedarf', 'schreibwarenladen'],
      it: ['cancelleria', 'ufficio', 'articoli per ufficio', 'materiale scolastico'],
    },
    products: [
      ['Pens', 'Bolígrafos', 'Stylos', 'Kugelschreiber', 'Penne'],
      ['Pencils', 'Lápices', 'Crayons', 'Bleistifte', 'Matite'],
      ['Notebook', 'Libreta', 'Cahier', 'Notizbuch', 'Quaderno'],
      ['Printer paper', 'Folios', 'Papier A4', 'Druckerpapier', 'Carta per stampante'],
      ['Clear tape', 'Celo', 'Ruban adhésif', 'Klebeband', 'Nastro adesivo'],
      ['Glue', 'Pegamento', 'Colle', 'Kleber', 'Colla'],
      ['Scissors', 'Tijeras', 'Ciseaux', 'Schere', 'Forbici'],
      ['Markers', 'Rotuladores', 'Feutres', 'Filzstifte', 'Pennarelli'],
      ['Envelopes', 'Sobres', 'Enveloppes', 'Briefumschläge', 'Buste da lettera'],
    ],
  },
  {
    id: 'bulk',
    onlyIfExists: true,
    icon: '⚖️',
    color: '#8a9a1f',
    names: { en: 'Bulk', es: 'Granel', fr: 'Vrac', de: 'Unverpackt', it: 'Sfuso' },
    aliases: {
      en: ['bulk bins', 'bulk foods', 'loose', 'zero waste', 'by weight'],
      es: ['a granel'],
      fr: ['en vrac', 'au poids', 'zéro déchet'],
      de: ['lose ware', 'lose', 'offene ware', 'nach gewicht', 'zero waste', 'loseware'],
      it: ['sfusi', 'prodotti sfusi', 'alla spina', 'a peso', 'zero waste'],
    },
    products: [
      ['Bulk legumes', 'Legumbres a granel', 'Légumineuses en vrac', 'Lose Hülsenfrüchte', 'Legumi sfusi'],
      ['Bulk nuts', 'Frutos secos a granel', 'Fruits secs en vrac', 'Lose Nüsse', 'Frutta secca sfusa'],
      ['Bulk olives', 'Aceitunas a granel', 'Olives en vrac', 'Lose Oliven', 'Olive sfuse'],
      ['Bulk spices', 'Especias a granel', 'Épices en vrac', 'Lose Gewürze', 'Spezie sfuse'],
      ['Bulk pasta', 'Pasta a granel', 'Pâtes en vrac', 'Lose Nudeln', 'Pasta sfusa'],
      ['Bulk cereals', 'Cereales a granel', 'Céréales en vrac', 'Lose Cerealien', 'Cereali sfusi'],
    ],
  },
  {
    id: 'tools',
    onlyIfExists: true,
    icon: '🔧',
    color: '#5a6270',
    names: { en: 'Tools', es: 'Herramientas', fr: 'Outillage', de: 'Werkzeug', it: 'Ferramenta' },
    aliases: {
      en: ['hardware', 'diy', 'hardware store', 'home improvement'],
      es: ['ferreteria', 'bricolaje'],
      fr: ['bricolage', 'quincaillerie', 'outils', 'brico'],
      de: ['baumarkt', 'heimwerken', 'werkzeuge', 'eisenwaren', 'diy', 'heimwerkerbedarf'],
      it: ['fai da te', 'bricolage', 'attrezzi', 'utensili', 'attrezzatura'],
    },
    products: [
      ['Electrical tape', 'Cinta aislante', 'Ruban isolant', 'Isolierband', 'Nastro isolante'],
      ['Duct tape', 'Cinta americana', 'Adhésif toilé', 'Gewebeband', 'Nastro americano'],
      ['Screws', 'Tornillos', 'Vis', 'Schrauben', 'Viti'],
      ['Wall anchors', 'Tacos', 'Chevilles', 'Dübel', 'Tasselli'],
      ['Cable ties', 'Bridas', 'Colliers de serrage', 'Kabelbinder', 'Fascette'],
      ['Silicone sealant', 'Silicona', 'Silicone', 'Silikon', 'Silicone'],
      ['Sandpaper', 'Papel de lija', 'Papier de verre', 'Schleifpapier', 'Carta vetrata'],
      ['Work gloves', 'Guantes de trabajo', 'Gants de travail', 'Arbeitshandschuhe', 'Guanti da lavoro'],
      ['Strong glue', 'Pegamento fuerte', 'Colle forte', 'Kraftkleber', 'Colla extra forte'],
    ],
  },
  {
    id: 'decor',
    onlyIfExists: true,
    icon: '🖼️',
    color: '#2564cf',
    names: { en: 'Decor', es: 'Decoración', fr: 'Décoration', de: 'Deko', it: 'Decorazione' },
    aliases: {
      en: ['home decor', 'homewares', 'decoration'],
      es: ['deco', 'hogar y decoracion'],
      fr: ['déco', 'décoration intérieure'],
      de: ['dekoration', 'wohnaccessoires', 'wohndeko'],
      it: ['deco', 'arredo casa', 'casa e decorazione', "complementi d'arredo"],
    },
    products: [
      ['Tealights', 'Velas de té', 'Bougies chauffe-plat', 'Teelichter', 'Lumini'],
      ['Hangers', 'Perchas', 'Cintres', 'Kleiderbügel', 'Grucce'],
      ['Storage boxes', 'Cajas de almacenaje', 'Boîtes de rangement', 'Aufbewahrungsboxen', 'Scatole portaoggetti'],
      ['Photo frames', 'Marcos de fotos', 'Cadres photo', 'Bilderrahmen', 'Cornici'],
      ['Cushion covers', 'Fundas de cojín', 'Housses de coussin', 'Kissenbezüge', 'Fodere per cuscini'],
      ['Tote bags', 'Bolsas de tela', 'Sacs en tissu', 'Stoffbeutel', 'Borse di stoffa'],
    ],
  },
  {
    id: 'garden',
    onlyIfExists: true,
    icon: '🌱',
    color: '#107c41',
    names: { en: 'Garden', es: 'Jardinería', fr: 'Jardinage', de: 'Garten', it: 'Giardinaggio' },
    aliases: {
      en: ['gardening', 'plants', 'garden center', 'yard'],
      es: ['jardin', 'plantas'],
      fr: ['jardin', 'plantes', 'jardinerie'],
      de: ['gartenarbeit', 'pflanzen', 'gärtnerei', 'gartencenter', 'gartenbedarf'],
      it: ['giardino', 'piante', 'vivaio', 'orto', 'garden'],
    },
    products: [
      ['Potting soil', 'Tierra para macetas', 'Terreau', 'Blumenerde', 'Terriccio'],
      ['Fertilizer', 'Abono', 'Engrais', 'Dünger', 'Concime'],
      ['Plant pots', 'Macetas', 'Pots de fleurs', 'Blumentöpfe', 'Vasi'],
      ['Seeds', 'Semillas', 'Graines', 'Samen', 'Semi'],
      ['Garden gloves', 'Guantes de jardín', 'Gants de jardinage', 'Gartenhandschuhe', 'Guanti da giardino'],
      ['Watering can', 'Regadera', 'Arrosoir', 'Gießkanne', 'Annaffiatoio'],
      ['Pruning shears', 'Tijeras de podar', 'Sécateur', 'Gartenschere', 'Cesoie'],
      ['Plant insecticide', 'Insecticida para plantas', 'Insecticide pour plantes', 'Insektizid für Pflanzen', 'Insetticida per piante'],
    ],
  },
  {
    id: 'toys',
    onlyIfExists: true,
    icon: '🧸',
    color: '#7b61c9',
    names: { en: 'Toys', es: 'Juguetes', fr: 'Jouets', de: 'Spielzeug', it: 'Giocattoli' },
    aliases: {
      en: ['toy', 'games'],
      es: ['juguete', 'juegos'],
      fr: ['jouet', 'jeux', 'jeu'],
      de: ['spielsachen', 'spiele', 'spiel', 'kinderspielzeug'],
      it: ['giocattolo', 'giochi', 'gioco', 'giochi per bambini'],
    },
    products: [
      ['Puzzle', 'Puzzle', 'Puzzle', 'Puzzle', 'Puzzle'],
      ['Board game', 'Juego de mesa', 'Jeu de société', 'Brettspiel', 'Gioco da tavolo'],
      ['Ball', 'Pelota', 'Ballon', 'Ball', 'Palla'],
      ['Modeling clay', 'Plastilina', 'Pâte à modeler', 'Knete', 'Plastilina'],
      ['Paints', 'Pinturas', 'Peintures', 'Malfarben', 'Tempere'],
      ['Doll', 'Muñeco', 'Poupée', 'Puppe', 'Bambola'],
      ['Toy car', 'Coche de juguete', 'Voiture miniature', 'Spielzeugauto', 'Macchinina'],
      ['Building blocks', 'Bloques de construcción', 'Briques de construction', 'Bausteine', 'Costruzioni'],
    ],
  },
  {
    id: 'diet',
    onlyIfExists: true,
    icon: '🥗',
    color: '#107c41',
    names: { en: 'Health food', es: 'Diet', fr: 'Diététique', de: 'Gesunde Ernährung', it: 'Alimentazione sana' },
    aliases: {
      en: ['diet', 'vegan', 'gluten free', 'dietary', 'special diets', 'natural foods', 'health foods'],
      es: ['dietetica', 'vegano', 'sin gluten'],
      fr: ['diet', 'vegan', 'végane', 'sans gluten', 'régime', 'produits diététiques'],
      de: ['diät', 'vegan', 'glutenfrei', 'reformhaus', 'reform', 'ernährung', 'diätprodukte'],
      it: ['dietetici', 'salutistici', 'vegano', 'senza glutine', 'biologico', 'bio'],
    },
    products: [
      ['Oat milk', 'Bebida de avena', "Boisson à l'avoine", 'Haferdrink', "Bevanda d'avena"],
      ['Soy milk', 'Bebida de soja', 'Boisson au soja', 'Sojadrink', 'Bevanda di soia'],
      ['Almond milk', 'Bebida de almendras', 'Boisson aux amandes', 'Mandeldrink', 'Bevanda di mandorle'],
      ['Tofu', 'Tofu', 'Tofu', 'Tofu', 'Tofu'],
      ['Seitan', 'Seitán', 'Seitan', 'Seitan', 'Seitan'],
      ['Whole wheat bread', 'Pan integral', 'Pain complet', 'Vollkornbrot', 'Pane integrale'],
      ['Rice cakes', 'Tortitas de arroz', 'Galettes de riz', 'Reiswaffeln', 'Gallette di riso'],
      ['Sweetener', 'Edulcorante', 'Édulcorant', 'Süßstoff', 'Dolcificante'],
      ['Protein powder', 'Proteína en polvo', 'Protéines en poudre', 'Proteinpulver', 'Proteine in polvere'],
      ['Protein bars', 'Barritas proteicas', 'Barres protéinées', 'Proteinriegel', 'Barrette proteiche'],
    ],
  },
  {
    id: 'pharmacy',
    onlyIfExists: true,
    icon: '💊',
    color: '#c2407c',
    names: { en: 'Pharmacy', es: 'Farmacia', fr: 'Pharmacie', de: 'Apotheke', it: 'Farmacia' },
    aliases: {
      en: ['drugstore', 'chemist', 'medicine', 'medicines', 'first aid', 'first aid kit', 'medicine cabinet'],
      es: ['parafarmacia', 'botiquin'],
      fr: ['parapharmacie', 'médicaments', 'trousse de secours', 'pharmacie familiale'],
      de: ['medikamente', 'arzneimittel', 'hausapotheke', 'erste hilfe', 'reiseapotheke', 'verbandskasten'],
      it: ['parafarmacia', 'medicinali', 'farmaci', 'pronto soccorso', 'cassetta del pronto soccorso'],
    },
    products: [
      ['Paracetamol', 'Paracetamol', 'Paracétamol', 'Paracetamol', 'Paracetamolo'],
      ['Ibuprofen', 'Ibuprofeno', 'Ibuprofène', 'Ibuprofen', 'Ibuprofene'],
      ['Adhesive bandages', 'Tiritas', 'Pansements', 'Pflaster', 'Cerotti'],
      ['Rubbing alcohol', 'Alcohol', 'Alcool à 70°', 'Desinfektionsalkohol', 'Alcol denaturato'],
      ['Hydrogen peroxide', 'Agua oxigenada', 'Eau oxygénée', 'Wasserstoffperoxid', 'Acqua ossigenata'],
      ['Saline solution', 'Suero fisiológico', 'Sérum physiologique', 'Kochsalzlösung', 'Soluzione fisiologica'],
      ['Gauze', 'Gasas', 'Compresses', 'Mullkompressen', 'Garze'],
      ['Thermometer', 'Termómetro', 'Thermomètre', 'Fieberthermometer', 'Termometro'],
      ['Face masks', 'Mascarillas', 'Masques', 'Schutzmasken', 'Mascherine'],
      ['Vitamin C', 'Vitamina C', 'Vitamine C', 'Vitamin C', 'Vitamina C'],
    ],
  },
];

/**
 * The catalog, one structure for every language:
 * `{ id, icon, color, onlyIfExists?, names: { en, es, fr, de, it }, aliases: { en: [], … }, products: { en: [], … } }`.
 * The product rows of SOURCE are turned into one list per language here; a row
 * that does not have all five texts stops the start, it is a bug in the data.
 */
export const CATALOG = SOURCE.map(({ products, ...category }) => {
  products.forEach((row) => {
    if (row.length !== LANGS.length || row.some((text) => !String(text).trim())) {
      throw new Error(`Catalog: "${category.id}" has an incomplete product row: ${JSON.stringify(row)}`);
    }
  });
  return {
    ...category,
    products: Object.fromEntries(LANGS.map((lang, i) => [lang, products.map((row) => row[i])])),
  };
});

/** "es", "es-ES", "es_ES" → "es"; anything the catalog does not speak → English. */
function languageCode(lang) {
  const code = String(lang ?? '').toLowerCase().split(/[-_]/)[0];
  return LANGS.includes(code) ? code : 'en';
}

const views = new Map();

/**
 * The catalog in one language: for each category its `id`, `name`, `aliases`,
 * `icon`, `color`, `onlyIfExists` and `products`, plus `productKeys`: for each
 * product (same index), the history keys (`itemKey`) of its name in EVERY
 * language, so a list whose history already knows a product by any of its five
 * names does not get it a second time. The entries are always the same
 * objects, so they can be used as keys (see `matchCategories`).
 */
export function catalogFor(lang = 'en') {
  const code = languageCode(lang);
  if (!views.has(code)) {
    views.set(code, CATALOG.map((category) => ({
      id: category.id,
      name: category.names[code],
      aliases: category.aliases[code],
      icon: category.icon,
      color: category.color,
      onlyIfExists: Boolean(category.onlyIfExists),
      products: category.products[code],
      productKeys: category.products[code].map((_, i) => [
        ...new Set(LANGS.map((lang) => itemKey(category.products[lang][i]))),
      ]),
    })));
  }
  return views.get(code);
}

/**
 * The history keys that are the name of two different products, in some
 * languages: "paprika" is the bell pepper in German and the spice in English.
 * A history row with such a key cannot say which of them it stands for.
 */
const SHARED_KEYS = (() => {
  const owner = new Map();
  const shared = new Set();
  CATALOG.forEach((category) => category.products.en.forEach((_, i) => {
    for (const key of new Set(LANGS.map((lang) => itemKey(category.products[lang][i])))) {
      const product = `${category.id}:${i}`;
      if (owner.has(key) && owner.get(key) !== product) shared.add(key);
      else owner.set(key, product);
    }
  }));
  return shared;
})();

/** True when `key` (an `itemKey`) is the name of more than one catalog product. */
export const isSharedKey = (key) => SHARED_KEYS.has(key);

/**
 * Which of a list's existing categories each category of the catalog (in
 * `lang`) should fill, instead of creating a repeated one.
 *
 * It goes in two passes, first by exact name and then by alias, so that a loose
 * alias does not take a category that another one of the catalog names
 * outright: with "Greengrocer" and "Chilled" in the same list, "Chilled" takes
 * its own and the fruit goes to "Greengrocer". A category of the list is given
 * to a single one of the catalog.
 *
 * The names and aliases of ALL the languages count (the requested language's
 * first), so a list set up in Spanish keeps being matched after the person
 * switches to English: "Frutería" is still the fruit section.
 *
 * @param {{id: number, name: string}[]} existing  the list's categories
 * @param {string} [lang]
 * @returns {Map<object, object>} catalog entry (from `catalogFor(lang)`) → category of the list;
 *   an entry that is not in the map has no equivalent yet.
 */
export function matchCategories(existing, lang = 'en') {
  const code = languageCode(lang);
  const order = [code, ...LANGS.filter((other) => other !== code)];
  const byName = new Map(existing.map((category) => [norm(category.name), category]));
  const assigned = new Map();
  const taken = new Set();       // so the same category is not given to two of the catalog

  const claim = (entry, labels) => {
    for (const label of labels) {
      const found = byName.get(norm(label));
      if (found && !taken.has(found.id)) {
        assigned.set(entry, found);
        taken.add(found.id);
        return;
      }
    }
  };

  const entries = catalogFor(code);
  const source = new Map(CATALOG.map((category) => [category.id, category]));
  for (const entry of entries) {                       // 1st pass: exact name
    claim(entry, order.map((lng) => source.get(entry.id).names[lng]));
  }
  for (const entry of entries) {                       // 2nd pass: aliases
    if (assigned.has(entry)) continue;
    claim(entry, order.flatMap((lng) => source.get(entry.id).aliases[lng]));
  }
  return assigned;
}
