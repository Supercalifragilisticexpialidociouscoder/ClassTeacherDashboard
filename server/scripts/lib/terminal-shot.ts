/**
 * Draws a realistic terminal screenshot as a PNG, so seeded students have real image evidence for
 * their lab steps (the browser version of this lived in LabTrack's images.js). Demo data only.
 *
 * Glyphs come from a 4-bit alpha atlas of printable ASCII (Menlo 15px, 9×18 cells), captured once
 * from a browser canvas and stored deflated below.
 */
import { inflateSync } from 'node:zlib';
import { makePng } from './sample-files.js';

const FONT = 'eJztmX+MG8d1x7+7PJJHHneXshyjqRqTlpI0/cdkfIqDBnGOVg/9EdjmJUid1HF1Z6VWgSDQsU4MI/4RXlMU6T8VGQNtkAYR2SJok0McMj/aonWsZVIEcBNBSweNjRo47dpSGkuyuEvyeD+Wu/PqmV3y7nQ6ywhQGCgyf9zuzuwM38x7n/fevgN+1f5/tYeA299sGf7P2yMPBdc//fS2zon8myUOYl8Sl+iX0tt7I2lMfjvRDJ+eDK/SgwDuKgGoZREbvM6qchbyh/k1DbzzGBA5zncYyWL/9DQg3ZvH9PR0FtIDAH43u+cy46H9acjT/CHyGURuA3BoejovTfPFose4tPt5D18+j3cDt0l5QLoFcvYgcANwez6cfnseEXHzex/iE6azt0HOHwIih9LA/v1pRA7mgYPy9PR0GhqV9vNT0WgJwEgUoxBcE/UtOb8RXn/rJ+IyKQ5ukr/wd8D9eSB65kdvWCN7NoWawLNAhe04ag+wszYw2a0AagHxH6eBFLlAfPiaqjItQLVeZ1mGFHnASQJM8qAQPQdMElJEfUwSlXJEhDvIz08QtfZYZILoZeC9fwkoPkDk5TFPJBP9nC9IqBENUCNP9jDVTxH5fOVsrgWjrhcAuxmjmSGUnmTSczCJLfAbiWiYjti0qRIR09owDgww4XlAauAj4RolLLZs4lv1MDEUcmwAsF8KpTJCpZlbgo6OIsPa24b4X8XBJLfp+82l6+viv68z7nO7aQJT/e29uRbUnuoA55Q2vkWvJN0OEN2UC0CZv9x7TfhFztef8a2kd61aKSXc97vQTQepv7hriIcP6U3I5MCYnUXMO/InmJ2db6vrNzHYx2r1XfOD9vEjtVbEvMLSoC60Cx9jKF64sZn72ecGMGdnC4nN2dl07T9uauVa0POHG1/L48a7e7IHoz61CqgEo09dmFn9e3pLWf0DyvObzH99yoP90LtKhz/ozuZ9pLqLdTTKFmBObUSYRGmtF5mdteegtaB0uRzFJcCw26FU/xhcFGdL0E5wmVzdPhTh/E0DlbmRuq/TtL1sNmwZTis3HrHiqI2wutVmdL588qOlS3EHWOSmIbASsnlcpwVA2i2G6sCG6UQ5mUDGAmQfOGcixXchOpFYhw3NyrX4ap0qoF7k3VFhXImfiXciHjpZ2cViowQG1VH6QraMJU6jVgIyjuiZ6iMuxDCyuZZRB8eqs5axZ6iu9DQLdtpEcpPf7POhORlx7uUlcKzSDErXjv6zamV6ZmHSTfKFyi2xwfl6eM56s9Ecby9msypMfQgcsF1M0WkLJ6iJ09RpQx/+BOYpP42zVwC108bkQDqX5+o+ap7x8QwfOsmqeIZPP+WdweTPzXU8QeflDnWaU22cif4Csf+5CCTOv4qpl+9Zwj1LJzudFmQ3xCq+I/jkWki9rFjyOd9eucO5gKT7qvx9EOfnRBV8h4Bm4bEbVpNLyOyiO7YJrb1IQmfAhAdEjCrKdzswzn0H2n+ulITGkuvxYcSD5kDjBsCdsXSKvrCysvJCmX2Rh0d7rlz469PtVNeDNnjcBwtkM2EePz6XcI8/KHxU7vnjZp6fPJDqyZ5ZhcDqyrNunxlp86CHVF9xoH+e32TaER82F4Arl2OldOGnHKPlYd6uQx2IH+kGZm6nA6xqTehb9J/+d7uq0FNDqP5TTtJvMCwO7Wb89PDf0LhElkJnXSR0B3iaOARmias7zmx/VQxVLtlLCj3lonKZLDTY2Wbu0um5A/rlf4UJ1cq0YXBjMpPrcRcMU/3o09/3gcV6iNViVaR2W1iJVks6qJwu4ID3BFsqj3pl4cRtxKlS2bgWVnZa8rQzvZAgs4Ai1ZFpmkgx6knEqAoUmzhAXlpzZEoLNXF9vZ8upitEVH2r7RVec/hLKatCDL7igIhx8+CypfoKf6oRWYt1aZ9MPAaOsaIeAqwqrzZmzrtKr9iEPmcerPX5zYfYo3YpQXz1EVaVhflq7VaWqcOwgCIVgNRa4DdimwFWkbzwZqP9Q2IwS6oT9xABQ9lSuzDTaKShOTE+JI56FK3MklB3+d6NXIkPqd1wutqNMiQZpMQg9FOKgw7MtNY2pAe0trrKFSUM1M5PnFwNsZLpbyRaw75tjpH/lLUCyWR/jrfaz2PmzFoycNHFeiCGpNMPYx1ilwVLnU7nUjBtvo7cj3t6PsCq1oT8DCukuoqDd0t6K7cuE5BaRZTMNRgvUg8TRwDMZlHxxo74LqpisYnLSjtjFau1OW3wOJP8ACujYB4/Xki4f/iR+CZodSdWZLcDrF6iR/tM6ZrvGGJqoBC50SGm1jJEJcRMKo2xkodT/djAW12Hyh2H3gJiXhg9xAaKV/uN6DcNS+mhkdcXgFxTYhKdOTtAsss9fcZSutyrCy9tAhWqC3XH+8UHNsWQj5Sj9KBnfW58jTqw+Hw6+D2OVXw9tpHoVZ7cxAzlUaxzivQSbGGLnJIoOfqp1WSYzmyKv9LTTL+cR47aDfcoe1830zsdDAu+OkCCXPzxClup8ucTnU4n8BI8HrPNVDfAqsz95YQfHc7adwIyA/EXJMbpy1iyybbSqUka57VRYxPJPrQvbuDs1PArQzAk+yFWSnccreabCfPIzmjVNhcCrBSnMWMVv9qbaUEvmF9+CPzmTv/3KQsk2BZWqtXBTKPYKEz6buAYJeHsPZEiXSMrSNIVgonEgG90woVmFf2VlTmOVbEOJg58Cyvii3GsDq9pVT7EE6GsicRqhkfqJKdFp29vYZVpG+ni4/7iHIwW0OHnWG5BPjEYY/V5tT7jejtkyhBPiXHBeFdJ+cUVE/PngjyFHxnf5lF3SAs7o9VNn4BIczXG9cStcl5kuqojPBugOZoFI49KFZk2zCxuULfSqYjOnkwSkSudou8CjSwuaU3Vson4rPISDx65FkicQ2JdJCyJVZEEhlh1ZS9CaYGVhWSfwTZv8aH0uHIlfpNpi9xI6YVY8TA20wRzmCOR0hMaBMclSMrYtbCitOYoXY7VXIBVEBPGWDk7sPorb4TVwqYY4pmMmO4JrPgHwK/ZSyFWmgUz08Zw6Doo0hwSAx+Y4Qc+jlblKvZhngUfDtJtgUyJbg3Iqh9cBdaTl9fRCDNSMwhZiZ/mjrwYRCs7TDZjPO7wzw9zgXtsG5jpCQdP8iOP2J8GogxmWnWgCrLUXpB48FmqJ2TeuG95efmjdDENSHkoLf0rbOYH+/Q8Q2o9uQFJ9lBujbFSe6iNsYpkYSPXSnoBVkBjxopRT+0KUwf/TZJ8qL2ISBk4VhZsRL0BVF8hGKViW2hwvjVyHom1a2CVa00QzAWlm3CFNuctYbxBtIpejdVAWRMxZYyV5nBjm1MczZIZksH5eMIsUj2ZIT7kzjjDcHOf0shRCTfzr6mrksC3hMKUQ094TrGgXPQIUF65XHQ/TkFtJc7jbiMPyFx3HCttxOPiUBg+4uyJdfx6w/17zVv+huw+ynWpOJL7GJUm2eM+Ij5XzqcYHvss5cMkUBzQ/cKdflVELT2Pxn6bXVxHzNU2v0XZjPtJJ3fZ7MFcXv4HjhUWN04EWD1qvlgq/5NhyR7UwdRweflogJVK2doLZj1Q7gtmPdNGue5/wbCEUox/0VvQ+Nd6vWYV2zDmuAbV4fJyKcCKf2zswsp+2HYU9kceMpsfs1LuUYbaK/dZHCvoz9oBVu88sfaJAKu5HE+xvv6bY6waP9KbCrvPg/49M8Dqmw8aVajuZ1B7wbagURq6ZTZTazxqmg6mvEce3uvbKh4WMLTmEHiChlngDi9bpmHYr7bDpP03OIa38HOub2ElPqmT5CJCRFkicm4m+oGgMUNUR5JYVjiZDxDLx4nmAqw096oT4QvJQ9zC86uMReQX+AyZ2A9FyaJQ435qkYY3jEoWEzatckOZt3SiTY5VzkK5B4NaQRlBp+ckDvHbiM4LXyebvCpitDE1iHpqn8dSrkHi9Y8gJjfmdmMVs30bps2yuId83Eq2hQaf0HgtLBmeL7CaJKJmWLIotzFhrpXfHmIlGbyEYrOsZFJHYJUQdZuj1JZsvyPkibuJ9biHqXXEPcAgau9VstjZLoTXSGHUU8kjvrr9lfnu1r1I1SDduW1Yng3LGpHf4X+PjLo/DEijhyjtLn0ACb+w/XH89tbS28ffce2S6o2jld9CgUVKh0eFvbfvXYfUqCQ2E1QCdzQRIXgCLx8BZP6jE+Pt5rZXHjp7yaM4fPrhUWHq8Gho1/7QGG1QVAKHQI3temfc1MKurmPAe7Y/J7cj8du/XA26cc0qU4xo7Zda7pot8gaqPON27zH++0vBFZA7nU7npevMmfja3dvEfU+juteLYeZ7bV1ua5HKuOIa+1uB1VUF9p3tzr2HRu2TrzP9DTZpDwN/75ffvH8/7GhvW1lZWbnePudpm9Wq9NO93gsLia9b+hbN3unvhteX81ftDbYbtxv2ob01ezB843rryTstOLmwdf+/MfTUUA==';
const CW = 9;
const CH = 18;
const ATLAS_W = CW * 95;
let atlas: Buffer | null = null;

type RGB = [number, number, number];
const hex = (h: string): RGB => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];

function alpha(code: number, gx: number, gy: number): number {
  atlas ??= inflateSync(Buffer.from(FONT, 'base64'));
  const p = gy * ATLAS_W + (code - 32) * CW + gx;
  const b = atlas[p >> 1];
  return ((p & 1) === 0 ? b >> 4 : b & 15) / 15;
}

class Canvas {
  px: Buffer;
  constructor(public w: number, public h: number, bg: RGB) {
    this.px = Buffer.alloc(w * h * 3);
    for (let i = 0; i < w * h; i++) this.px.set(bg, i * 3);
  }
  blend(x: number, y: number, c: RGB, a: number) {
    if (x < 0 || y < 0 || x >= this.w || y >= this.h || a <= 0) return;
    const i = (y * this.w + x) * 3;
    for (let k = 0; k < 3; k++) this.px[i + k] = Math.round(this.px[i + k] * (1 - a) + c[k] * a);
  }
  rect(x: number, y: number, w: number, h: number, c: RGB) {
    for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) this.blend(xx, yy, c, 1);
  }
  circle(cx: number, cy: number, r: number, c: RGB) {
    for (let yy = cy - r - 1; yy <= cy + r + 1; yy++) {
      for (let xx = cx - r - 1; xx <= cx + r + 1; xx++) {
        const d = Math.hypot(xx + 0.5 - cx, yy + 0.5 - cy);
        this.blend(xx, yy, c, Math.max(0, Math.min(1, r - d + 0.5)));
      }
    }
  }
  /** Draws text with its top-left at (x, y); returns the x after the last character. */
  text(s: string, x: number, y: number, c: RGB): number {
    for (const ch of s) {
      const code = ch.charCodeAt(0);
      if (code > 32 && code < 127) {
        for (let gy = 0; gy < CH; gy++) for (let gx = 0; gx < CW; gx++) this.blend(x + gx, y + gy, c, alpha(code, gx, gy));
      }
      x += CW;
    }
    return x;
  }
}

export interface ShotStyle { style: 'linux' | 'windows'; cwd?: string }

/** Lines starting with "$" are commands typed at the prompt; the rest is program output. */
export function terminalShot(user: string, lines: string[], opts: ShotStyle): Buffer {
  const win = opts.style === 'windows';
  const cwd = opts.cwd ?? '~';
  const lineH = 22;
  const W = 760;
  const H = Math.max(320, 48 + (lines.length + 1) * lineH + 14);
  const theme = win
    ? { bg: hex('#0c0c0c'), bar: hex('#1f1f1f'), barText: hex('#cccccc'), prompt: hex('#cccccc'), cmd: hex('#f2f2f2'), out: hex('#cccccc') }
    : { bg: hex('#2b2d31'), bar: hex('#3a3c42'), barText: hex('#c9ccd1'), prompt: hex('#7ee787'), cmd: hex('#e6e6e6'), out: hex('#c9d1d9') };
  const cv = new Canvas(W, H, theme.bg);
  cv.rect(0, 0, W, 30, theme.bar);
  if (win) {
    cv.text('Command Prompt', 14, 6, theme.barText);
    cv.rect(W - 104, 15, 10, 1, theme.barText);
    for (const [x, y, w, h] of [[W - 66, 10, 10, 1], [W - 66, 19, 10, 1], [W - 66, 10, 1, 10], [W - 57, 10, 1, 10]]) cv.rect(x, y, w, h, theme.barText);
    for (let i = 0; i < 10; i++) { cv.blend(W - 28 + i, 10 + i, theme.barText, 1); cv.blend(W - 19 - i, 10 + i, theme.barText, 1); }
  } else {
    (['#ff5f57', '#febc2e', '#28c840'] as const).forEach((col, i) => cv.circle(18 + i * 20, 15, 6, hex(col)));
    const title = `${user}@lab-pc: ${cwd}`;
    cv.text(title, Math.round((W - title.length * CW) / 2), 6, theme.barText);
  }
  const prompt = win ? `C:\\Users\\${user}>` : `${user}@lab-pc:${cwd}$ `;
  let y = 42;
  for (const ln of lines) {
    if (ln.startsWith('$')) {
      const x = cv.text(prompt, 16, y, theme.prompt);
      cv.text(ln.slice(1).trim(), x, y, theme.cmd);
    } else {
      cv.text(ln, 16, y, theme.out);
    }
    y += lineH;
  }
  const x = cv.text(prompt, 16, y, theme.prompt);
  cv.rect(x + 2, y + 2, 8, 15, theme.cmd);
  return makePng(W, H, cv.px);
}
