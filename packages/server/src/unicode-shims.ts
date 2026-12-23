function unpack(packed: string): RegExp {
  let point = 0
  return new RegExp(
    packed.replace(/ (-?[0-9a-z]+)/g, (_match, step: string) => {
      point += parseInt(step, 36)
      return `\\u${point.toString(16).toUpperCase().padStart(4, '0')}`
    }),
  )
}

export const Any =
  /[\0-\uD7FF\uE000-\uFFFF]|[\uD800-\uDBFF][\uDC00-\uDFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?:[^\uD800-\uDBFF]|^)[\uDC00-\uDFFF]/
export const Cc = unpack('[\\0-\\x1F\\x7F-\\x9F]')
export const Cf = unpack(
  '[\\xAD 16o- 5 n 5d 1e ap 1 29 2zw 1kt- 4 r- 4 1e- 4 2- 9 17yo 6y- 2]| -7w7[ xl g]| -xs[ tf- f]| -sw[ vl- 3]| -vj[ 11b- 7]| -fu[ 5d v- 2n]',
)
export const P = unpack(
  '[!-#%-\\*,-\\/:;\\?@\\[-\\]_\\{\\}\\xA1\\xA7\\xAB\\xB6\\xB7\\xBB\\xBF ou 9 cz- 5 16 1 1g 2 3 3 19 1 l 1 2 1 e 2- 2 23- 3 2v 18- d 6i- 2 1j- e w 7a 1 b 3x 3d 3e av d a8 2j b 1 4p- e 2 12- 3 20 23- 4 5 1 34- 5 4s h1- 8 48 ha 19 1 27- 2 20 1 4e- 2 2- 2 12- a 8q 1 61 1 3l- 6 2- 5 4h 1 b- 6 t- 2 3h- 3 1o- 4 1r 1 1t- 7 c n1- n 9- j 2- c 2- b v 1 f 1 hm- 3 u 1 u6- d 28 1 w- 9 b8- l 1s- 3 x 1 l8- 3 2 1 35 40- 1a 2- v 3- b bo- 2 5- 9 3- b h d 2r 2j mwz 1 7i- 2 2s b 38- 5 al- 3 2f 1 15- 2 2 1e 1 1c 2q- c h 1 3h- 3 3j 1 h 1 6y g2b 1 5t- 9 n- y 2- d 2 5 2 1 46- 2 2- 5 2- 3 b 1 4 1 r- 2 2 s 2 2- 6]| -7s5[ zk- 2 il 1d]| -1jj 12m| -12l[ ut 5k w 7l- 8 13 35- 6 1v- 6 2i- 3]| -1i1[ 12j 8v z 3p- 4 19- 3]| -1hh[ ub- 6 32 1 2- 3 3j- 3 1d 1 28- 3 5 e 2- 2 2h- 5 30 8b 1 2 1]| -1jn[ ue- 4 b 1 2 2x 6z- m 2y- 2 t- c 25 3n- 2]| -1fc[ tx 7d- 2 4c 2l- 7 2c- 2 2- 4 2m- 9 60]| -1ju[ u2- 4 17 1 hy 1 23- c 4w]| -1km[ vb- 4]| -vd[ 1k6 1]| -1js[ 190 1 3q 1u- 4 9]| -1ex[ 11u- 2 88- 3 94]| -1ir vk| -vd[ 18x- 4]| -18y 152| -151[ 10k 1]',
)
export const S = unpack(
  '[\\$\\+<->\\^`\\|~\\xA2-\\xA6\\xA8\\xA9\\xAC\\xAE-\\xB1\\xB4\\xB8\\xD7\\xF7 jm- 3 d- d 6- 6 2 2- g 3a f 1 35 3w 7f- 2 3b- 2 3 3 1 5r b k 1 6w 8 1 3t a2 1 7 1 6u 3j 3n- 7 3p 5s 16 5i 5e- 2 g 2- 2 3- 5 l 2 2 3q- 7 2- 5 2 1 6- 3 5i 1 kx- 9 k4 a6 9x 4e- x 9u- 9 a- 8 u9 2- 2 c- 2 e- 2 e- 2 e 1 1y e 14- 2 e- 2 k- x 1r 1 2- 3 2 1 b 2- 2 6- 5 2 2 2 5 c 1 5- 4 6- 3 2 1n 1 5- af 5- s 3- 72 n- a 2a- 25 n- h3 19- 1c 3- u b- b6 n- 1q 5- v 3- ad 3- 3t 6e- 5 9y 1 1b- p 2- 2g d- 5x r- f 5 e 1 d m 1 7 1 2k 1 6s 1 5- 9 x- 11 a h- u c- t 9 g- v b- 12 g- 8v 535- 1r h3l- 1i fu- m a 1 2w 1 4e- 3 b- 3 fy- 2 6a f 1 fr2 3t- w a6- f 1t 1 1j- 7 19- 3 2r 2- 2 3 4b 7 h- 2 w 2 s 2 3m- 6 2- 6 e 1]| -7wd[ 113- 8 1m- g 3- 2 2- c 4 1c- 18]| -16i[ vp 1 gg]| -1c5[ 13f 1 8y- 7]| -1cj 1fe| -1fc[ 1ji- s]| -1jr[ 1eq- 3 6]| -1ee vh| -vd[ r1- 6n b- 2 4- c3 7- m g- g 2o- 37]| -1hr[ r0- 6t b- 12 3- 1n 6- 2 n 1 8- t 5- 1o m- 1t 4 57- 2e]| -1ep[ 1ak q w q w q w q w q]| -1hp[ qy- e7 1k- 3 1f- 7 2- d 2 1]| -18u[ 107 c0]| -1c4[ vl 4 3i ci 1]| -1bp[ qs- 17 5- 2r d- e 3- e 2- e 2- 10 o- 4g 1l- s e- 17 5- 8 8 1 f- 5 4b- 73]| -1j6[ qr- k8 4- g 4- c 4- 61 7- b 5]| -1iq[ qq- b 5- 1j 9- 9 7- 13 9- t 3- b 5 1 f- 8 14- 9j 9- d 3- c 4- a 4- 1k 2 5- f 3- b 5- 9 8- 42 2- 2j b]',
)
export const Z = /[ \xA0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]/
