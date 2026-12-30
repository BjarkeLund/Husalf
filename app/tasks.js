// The cleaning list. Used by both the app and the worker, so this is the only
// place to edit it. Keep an item's id when you reword it; ids must be unique.
const group = (title, ...items) => ({ title, items: items.map(([id, text]) => ({ id, text })) });

export const EVERY_WEEK = [
  { title: 'Badeværelse', groups: [
    group('Bad', ['b-rist', 'Rist renses'], ['b-toer', 'Tøres af med klud']),
    group('Toilet',
      ['b-wc', 'WC rens'],
      ['b-braet', 'Tør bræt og bag bræt af med BANG'],
      ['b-boerste', 'Tøm børste for vand'],
      ['b-spand', 'Tøm skraldespand']),
    group('Håndvask', ['b-vask', 'Tør af'], ['b-blank', 'Brug klud til at gøre "blank"']),
    group('Resterende', ['b-overflader', 'Tag overflader']),
  ] },
  { title: 'Køkken', groups: [
    group('',
      ['k-komfur', 'Tør komfur af'],
      ['k-overflader', 'Tør overflader'],
      ['k-vask', 'Tør håndvask'],
      ['k-vaeg', 'Tør væg bag komfur af']),
  ] },
  { title: 'Resterende', groups: [
    group('',
      ['r-stoevsug', 'Støvsug'],
      ['r-maatte', 'Slå måtte af'],
      ['r-affald', 'Affald'],
      ['r-haandklaeder', 'Skift håndklæder/viskestykke']),
  ] },
];

export const FOCUS = {
  kitchen: { title: 'Køkkenfokus', groups: [
    group('', ['fk-komfur', 'Komfur med Kitchen Cleaner'], ['fk-vask', 'Håndvask med Kitchen Cleaner']),
    group('Overflader tørres af',
      ['fk-emhaette', 'Emhætte'],
      ['fk-koeleskab', 'Over køleskab'],
      ['fk-alex', 'ALEX IKEA-kommode'],
      ['fk-hylder', 'Skyhylder']),
    group('Resten',
      ['fk-klinker', 'Alle klinker'],
      ['fk-liste', 'Tør liste rundt i kanten af'],
      ['fk-stativ', 'Vask tørrestativ op'],
      ['fk-holder', 'Vask klud-/sæbeholder op'],
      ['fk-airfryer', 'Rengør airfryer']),
  ] },
  bathroom: { title: 'Badeværelsesfokus', groups: [
    group('Bad',
      ['fb-bruser', 'Gør bruserhovedets magnetting rent'],
      ['fb-bang', 'Gør rent med BANG, og tag shampoohylder'],
      ['fb-antikalk', 'Brug antikalk på brusekabine']),
    group('Toilet', ['fb-skrub', 'Skrub toilet'], ['fb-spand', 'Gør skraldespand rent']),
    group('Håndvask',
      ['fb-vask', 'Gør rent med BANG'],
      ['fb-kalk', 'Brug kalkfjerner'],
      ['fb-spejl', 'Rens spejl']),
    group('Resterende',
      ['fb-boerste', 'Vask toiletbørste'],
      ['fb-toej', 'Vask håndklæder, klude og viskestykker']),
  ] },
};

export const sectionsFor = (focus) => [FOCUS[focus], ...EVERY_WEEK];
export const taskIds = (focus) =>
  sectionsFor(focus).flatMap((s) => s.groups.flatMap((g) => g.items.map((i) => i.id)));
