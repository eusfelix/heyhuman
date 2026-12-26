/**
 * Mascota HeyHuman: ipostaze pictate (WebP, încorporate în src/gui/assets.js).
 * O ipostază pe context — nu se arată niciodată mai multe odată:
 *   hello    — bun venit / pornire
 *   curious  — așteaptă tokenul sau /start
 *   sleeping — botul e oprit
 *   confetti — doar la momentele de succes (bot pornit, update instalat), temporar
 *   oops     — eroare
 *   craciun  — sezonier (1 decembrie – 6 ianuarie), în locul lui „hello” și al avatarului
 */
export const POSES = ['hello', 'curious', 'sleeping', 'confetti', 'oops', 'craciun'];

export const ALT = {
  en: { hello: 'The HeyHuman goat waving hello', curious: 'The HeyHuman goat looking curious', sleeping: 'The HeyHuman goat sleeping', confetti: 'The HeyHuman goat celebrating with confetti', oops: 'The HeyHuman goat looking worried', craciun: 'The HeyHuman goat in a Santa hat' },
  ro: { hello: 'Capra HeyHuman care te salută', curious: 'Capra HeyHuman curioasă', sleeping: 'Capra HeyHuman dormind', confetti: 'Capra HeyHuman sărbătorind cu confetti', oops: 'Capra HeyHuman îngrijorată', craciun: 'Capra HeyHuman cu căciulă de Moș Crăciun' },
};

export const MASCOT_CSS = `
.mascot{position:relative}
.mascot img{display:block;width:100%;height:auto;aspect-ratio:1;object-fit:cover;border-radius:26px;box-shadow:0 12px 30px var(--shadow),0 0 0 3px var(--caramel);animation:hh-bob 6s ease-in-out infinite;transition:opacity .25s ease,transform .25s ease}
.mascot img.swap{opacity:0;transform:scale(.97)}
@keyframes hh-bob{0%,100%{transform:translateY(0)}50%{transform:translateY(-5px)}}
@media (prefers-reduced-motion:reduce){.mascot img{animation:none;transition:none}}
`;
