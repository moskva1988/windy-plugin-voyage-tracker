// Used by svelte-check (type checking). The rollup build configures its own preprocessors.
import sveltePreprocess from 'svelte-preprocess';

export default {
    preprocess: sveltePreprocess(),
};
