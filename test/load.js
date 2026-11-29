// loads the DSP module in Node the same way the worker does
global.self = global;
require('../src/js/dsp.js');
const D = {};
for (const m of global.LatheDSPModules) m(D);
module.exports = D;
