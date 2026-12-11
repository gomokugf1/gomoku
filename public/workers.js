// workers.js: the people shown on the "Who are we?" page, grouped by category.
//
// Add names under the right category, in any order: the page sorts them
// alphabetically. A plain name is enough:
//   Coders: ['Jeppe Dahl', 'Anna'],
// Or give more detail:
//   Coders: [{ name: 'Jeppe Dahl', role: 'Developer', text: 'Builds the game.' }],
// Everybody gets the same plain profile picture (assets/default-pfp.svg) unless
// an entry has its own: { name: '...', photo: 'assets/someone.jpg' }.
window.GOMOKU_WORKERS = {
  Coders: [
    'Egon Andresen',
    'Jeppe Dahl',
    'R.J',
    'Sofie Geertsen Blum',
    'Zachery DeGennaro',
  ],
  Infrastructure: [
    'Anders Nordstrøm',
    'Lauge Peitzsch Møller',
    'Mikkel Ejegod Nielsen',
  ],
  Cyber: [
    'Alexander Andersen',
    'Gustav Fryland',
    'Sean Beck Davis',
    'Sebastian Thomsen',
  ],
  'IT Support': [
    'Anton Nilsson',
    'Simon Hyldig-Hansen',
  ],
};
