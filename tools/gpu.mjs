// Quick check that headless Chrome is on the real GPU rather than SwiftShader.
import puppeteer from 'puppeteer-core';
const b = await puppeteer.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await b.newPage();
console.log(await p.evaluate(() => { const g = document.createElement('canvas').getContext('webgl2'); const e = g.getExtension('WEBGL_debug_renderer_info'); return [g.getParameter(e.UNMASKED_RENDERER_WEBGL), !!g.getExtension('EXT_color_buffer_float'), !!g.getExtension('EXT_disjoint_timer_query_webgl2'), !!g.getExtension('KHR_parallel_shader_compile'), g.getParameter(g.MAX_SAMPLES)]; }));
await b.close();
