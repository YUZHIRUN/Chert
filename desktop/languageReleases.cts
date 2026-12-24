import { supportCatalog, type SupportGroup } from './languages.js'

export const legacyDigests = new Map([
  ['6.5.5', '9ltT214oMb3Y1w5eAZMSigzrjzZnMI2Wa3Feq73rU/i4C56MkwrpfswfQYOr28C5pXr6dWwspNTMyeHXlzWMxg=='],
  ['6.5.4', '/cZr6qZyl08iYNLGsJ862CXXNI51LryRFRE40ejgoIjXZz0C1rGkD3/Ek5jM/8w1ceRjqtt4qx/KLMh4zBTgew=='],
])

export const grammarReleases: Record<string, [string, string]> = {
  '@codemirror/lang-css': ['6.3.1', 'kr5fwBGiGtmz6l0LSJIbno9QrifNMUusivHbnA1H6Dmqy4HZFte3UAICix1VuKo0lMPKQr2rqB+0BkKi/S3Ejg=='],
  '@codemirror/lang-html': ['6.4.12', 'pw2ReWKUqSkbvh76RAT4NYxiogRu+PWkR2ukAwO9uOgrm8uipkzjtKKtNpyeAQwHOqxEeSvAXZ6vr3AfyB9y/w=='],
  '@codemirror/lang-javascript': ['6.2.5', 'zD4e5mS+50htS7F+TYjBPsiIFGanfVqg4HyUz6WNFikgOPf2BgKlx+TQedI1w6n/IqRBVBbBWmGFdLB/7uxO4A=='],
  '@codemirror/lang-python': ['6.2.1', 'IRjC8RUBhn9mGR9ywecNhB51yePWCGgvHfY1lWN/Mrp3cKuHr0isDKia+9HnvhiWNnMpbGhWrkhuWOc09exRyw=='],
  '@codemirror/lang-rust': ['6.0.2', 'EZaGjCUegtiU7kSMvOfEZpaCReowEf3yNidYu7+vfuGTm9ow4mthAparY5hisJqOHmJowVH3Upu+eJlUji6qqA=='],
  '@codemirror/lang-vue': ['0.1.3', 'QSKdtYTDRhEHCfo5zOShzxCmqKJvgGrZwDQSdbvCRJ5pRLWBS7pD/8e/tH44aVQT6FKm0t6RVNoSUWHOI5vNug=='],
  '@codemirror/lang-xml': ['6.1.0', '3z0blhicHLfwi2UgkZYRPioSgVTo9PV5GP5ducFH6FaHy0IAJRg+ixj5gTR1gnT/glAIC8xv4w2VL1LoZfs+Jg=='],
  '@codemirror/lang-yaml': ['6.1.4', 'JbApYqMivIa6ZwP8kCqqAU70QVehZqypbf8wpsdFh1GpPjEdJD54plnduHpd4SgsTdrWoTo2xJdCS1BpE6yBxw=='],
  '@lezer/css': ['1.3.9', 'ZmzgvTOBdJWGIsY/ItAfN7UW8DV802oZG+jeG6E508SwEzz5YhuAajptpWPICvIyqYAD2+VjMdOS40GgGkyEOQ=='],
  '@lezer/html': ['1.3.13', 'oI7n6NJml729m7pjm9lvLvmXbdoMoi2f+1pwSDJkl9d68zGr7a9Btz8NdHTGQZtW2DA25ybeuv/SyDb9D5tseg=='],
  '@lezer/javascript': ['1.5.7', 'o3Rn+TzKuN25sdILOZFXi8hz4K/ed4OK0I+QrAi7Zzn3tXRBZmfsQrZpLX47ZYK/rZU8Vu4jLkz4SOSYRzBfjw=='],
  '@lezer/python': ['1.1.22', 'GWrnkZE2KAHPIcuMXiWlYsqR8yMj/1Nb2zQCeA4KpdmQWoJLPnXAVHRL2sZlJVCsgEfgAuyQF/n2hVmPyn7zEw=='],
  '@lezer/rust': ['1.0.3', 'XxErOjZzQ7yJt1agUT4fu9qQvESZ3acgoxpPaPTPOiUx+duCjaVAtZGFIgphkHxlN05djdVAIOy/wItShMEjqQ=='],
  '@lezer/xml': ['1.0.7', 'hsbTCF0KaRBCdr51nZckW0LWyuv5tD9gvW1wHYHfesCsp7OCR7Y48Vs+tAKW8E2fKU+LcCBoI9eziZkLwOH72w=='],
  '@lezer/yaml': ['1.1.0', 'BQYEPmT/2aOJM5mJ0dwDmGp33CyQb9XBAEh389zSnsvO/4WgPx1HGNqz5ZwP8hYkZaDNf757XyHIjAf2gUu49w=='],
  'lezer-toml': ['1.0.0', 'WRzDzRWuXUU2L0RLUSkb5o9nRhMntko8Z2PF6QIHZV+y81RNSZ3XsmECyevYHazA5S9Q4iRLM7njyXNngzILyQ=='],
}
export const grammarFile = (name: string) => name.replace('@', '').replace('/', '-') + '-' + grammarReleases[name][0] + '.tgz'

export function npmUrl(name: string, version: string) {
  return 'https://registry.npmjs.org/' + name + '/-/' + name.split('/').pop() + '-' + version + '.tgz'
}

export const nodeReleases = {
  'typescript-language-server': {
    version: '4.4.1',
    url: 'https://registry.npmjs.org/typescript-language-server/-/typescript-language-server-4.4.1.tgz',
    archive: 'vEvDw+cjY75afMN2rhx0z8sQtFDAUHoBniksBmB6NUZlDt0rEIwQq01VMiqyXFm9uZwcED2475cmDeXxoDHleg==',
    files: 'bcb82fdf7c0d389fff60d7e3188672c625733c37081f802ae58189dbdbe91646',
  },
  pyright: {
    version: '1.1.414',
    url: 'https://registry.npmjs.org/pyright/-/pyright-1.1.414.tgz',
    archive: 'FPZZb51jepDX4eP7TEYDeNFtmE3WgwkkEcJpvH3/QmUSsj0EAy3LXu+xB4T/FWDejtsXlCfFr/rbWFjwuwuXww==',
    files: '5447618cbe7ec02e523f821fb99953516c02a1d89e354324f2422b817ef77bb7',
  },
}
export const ruffRelease = {
  version: '0.17.8',
  url: 'https://files.pythonhosted.org/packages/78/5d/dea1523ad4c93242561f12253f1abf8007da8f065670190e1262fc6144a5/ruff-0.17.8-py3-none-win_amd64.whl',
  archive: '8113402adfdac5d658656755bc8c56f457d28a9396aa6668c97d14df7f6a46d2',
  files: '545e51b64a1caa3136a6347b6c058b2ed49093b30766ed57f44a56b1c031cf7e',
}
export const sdk = {
  version: '5.9.3',
  url: 'https://registry.npmjs.org/typescript/-/typescript-5.9.3.tgz',
  archive: 'jl1vZzPDinLr9eUt3J/t7V6FgNEw9QjvBPdysz9KfQDD41fQrC2Y4vKQdiaUpFT4bXlb1RHhLpp8wtm6M5TgSw==',
  files: '14486f61cd8266b7c1f379f50cfb085af3760ca22dbe72e10d8d1afce32f1806',
}

type Dependency = [name: string, version: string, sha512: string, license: string]
const protocolPackages: Dependency[] = [
  ['vscode-languageserver-textdocument', '1.0.12', 'cxWNPesCnQCcMPeenjKKsOCKQZ/L6Tv19DTRIGuLWe32lyzWhihGVJ/rcckZXJxfdKCFvRLS3fpBIsV/ZGX4zA==', 'MIT'],
  ['vscode-languageserver-types', '3.17.5', 'Ld1VelNuX9pdF39h2Hgaeb5hEZM2Z3jUrrMgWQAu82jMtZp7p3vJT3BzToKtZI7NgQssZje5o0zryOrhQvzQAg==', 'MIT'],
  ['vscode-uri', '3.1.0', '/BpdSx+yCQGnCvecbyXdxHDkuk55/G3xwnC0GqY4gmQ3j+A+g8kzzgB4Nk/SINjqn6+waqw3EgbVF2QKExkRxQ==', 'MIT'],
  ['@vscode/l10n', '0.0.18', 'KYSIHVmslkaCDyw013pphY+d7x1qV8IZupYfeIfzNA+nsaWHbn5uPuQRvdRFsa9zFzGeudPuoGoZ1Op4jrJXIQ==', 'MIT'],
]
const yamlPackages: Dependency[] = [
  ['yaml-language-server', '2.0.0', 'vT6ZEMTkXJA9Ixo07ByLgPkkt/L22fJdVDGAoB3EpPq3DCfKkMYeEeZdK5ECU6alwFUofhETo94/OV8GUxGuBg==', 'MIT'],
  ['@vscode/l10n', '0.0.18', 'KYSIHVmslkaCDyw013pphY+d7x1qV8IZupYfeIfzNA+nsaWHbn5uPuQRvdRFsa9zFzGeudPuoGoZ1Op4jrJXIQ==', 'MIT'],
  ['ajv', '8.20.0', 'Thbli+OlOj+iMPYFBVBfJ3OmCAnaSyNn4M1vz9T6Gka5Jt9ba/HIR56joy65tY6kx/FCF5VXNB819Y7/GUrBGA==', 'MIT'],
  ['fast-deep-equal', '3.1.3', 'f3qQ9oQy9j2AhBe/H9VC91wLmKBCCU/gDOnKNAYG5hswO7BLKj09Hc5HYNz9cGI++xlpDCIgDaitVs03ATR84Q==', 'MIT'],
  ['fast-uri', '3.1.9', 'hS/0Wt3Ya043oKXs0sIxrMpKQITXhMLIrVAKKXi4gozGC9v7YRWVnXIZzjNPTO02M9BdxLCWqK1yRXgNziVyJQ==', 'BSD-3-Clause'],
  ['json-schema-traverse', '1.0.0', 'NM8/P9n3XjXhIZn1lLhkFaACTOURQXjWhV4BA/RnOv8xvgqtqpAX9IO4mRQxSx1Rlo4tqzeqb0sOlruaOy3dug==', 'MIT'],
  ['require-from-string', '2.0.2', 'Xf0nWe6RseziFMu+Ap9biiUbmplq6S9/p+7w7YXP/JBHhrUDDUhwa+vANyubuqfZWTveU//DYVGsDG7RKL/vEw==', 'MIT'],
  ['ajv-draft-04', '1.0.0', 'mv00Te6nmYbRp5DCwclxtt7yV/joXJPGS7nM+97GdxvuttCOfgI3K4U25zboyeX0O+myI8ERluxQe5wljMmVIw==', 'MIT'],
  ['ajv-i18n', '4.2.0', 'v/ei2UkCEeuKNXh8RToiFsUclmU+G57LO1Oo22OagNMENIw+Yb8eMwvHu7Vn9fmkjJyv6XclhJ8TbuigSglPkg==', 'MIT'],
  ['jsonc-parser', '3.3.1', 'HUgH65KyejrUFPvHFPbqOY0rsFip3Bo5wb4ngvdi1EpCYWUQDC5V+Y7mZws+DLkr4M//zQJoanu1SP+87Dv1oQ==', 'MIT'],
  ['picomatch', '4.0.7', 'qcJu88Q2IWqJsDD529JKMdwGm/dvInW4HvQnRwiH9JtihJvzGOscDtHE3x1pBKeUOTysQ8kVmLnJ2kJu7yhcGA==', 'MIT'],
  ['prettier', '3.10.3', 'BTnIlluKDaNehpeqxmLdnGWzqQymkp9A7bk0oPcKBeXaTGreVa0Kc/Wmu/T1baKNCbxvDPBVCaRP4ZGCfL16QA==', 'MIT'],
  ['request-light', '0.5.8', '3Zjgh+8b5fhRJBQZoy+zbVKpAQGLyka0MPgW3zruTF4dFFJ8Fqcfu9YsAvi/rvdcaTeWG3MkbZv4WKxAn/84Lg==', 'MIT'],
  ['vscode-languageserver', '10.1.2', 'pXPWde3RytdeBVEs6PulOOT5OpeXC5GkWRpcT11f5rNn41jviQsAYPyAqJ/0oVGETQLKPJtYbHNiMPlfLb0NTQ==', 'MIT'],
  ['vscode-languageserver-protocol', '3.18.4', 'CCXbyr99dafRJzJH/0Ryk7ly5T8XPmSR0//OuF2w4m+9JiOin7zcAT5iET8GRE7Z9taFBejb3GbM0a0mbjdbrg==', 'MIT'],
  ['vscode-jsonrpc', '9.0.3', 'qETYf9PCl1lVfwR+oBmMfc4vP2nqLNA35ABxorw3j06+xlKRgDVxbLgKm4Y/xPL0YWdeDjLoI4ImICIT3nB0zQ==', 'MIT'],
  ['vscode-languageserver-types', '3.18.4', 'nQsacoiijvl0fRf2q28uFDrAVwRhdCa3QveiF7/CX0r18mLR5FU/1WskSsCKOjmEbtteKUnY8x8Yzxop+k0zwg==', 'MIT'],
  ['vscode-languageserver-textdocument', '1.0.16', 'qeNEuOi9a3qkqRf7Gfez2WL2VwlBTLCNekHBGO9kxPVUp9XuY15yfTJ9jwvOwKI0I2MhUUfZq95NSp+LK1CLQg==', 'MIT'],
  ['vscode-uri', '3.2.0', 'm2gXo3bn0G1kT9InzMf07fTbqMbGtyckj3bH5ktLO+1Ssv+yiATZ4dhwaQv9UZWxJh6E9IFGnQyjgWVDWVBDrg==', 'MIT'],
  ['yaml', '2.8.3', 'AvbaCLOO2Otw/lW5bmh9d/WEdcDFdQp2Z2ZUH3pX9U2ihyUY0nvLv7J6TrWowklRGPYbB/IuIMfYgxaCPg5Bpg==', 'ISC'],
]
const jsonPackages: Dependency[] = [
  ['vscode-json-languageservice', '5.6.4', 'i0MhkFmnQAbYr+PiE6Th067qa3rwvvAErCEUo0ql+ghFXHvxbwG3kLbwMaIUrrbCLUDEeULiLgROJjtuyYoIsA==', 'MIT'],
  ['jsonc-parser', '3.3.1', 'HUgH65KyejrUFPvHFPbqOY0rsFip3Bo5wb4ngvdi1EpCYWUQDC5V+Y7mZws+DLkr4M//zQJoanu1SP+87Dv1oQ==', 'MIT'],
  ...protocolPackages,
]
const xmlPackages: Dependency[] = [
  ['saxes', '6.0.0', 'xAg7SOnEhrm5zI3puOOKyy1OMcMlIJZYNJY7xLBwSze0UjhPLnWfj2GF2EpT0jmzaJKIWKHLsaSSajf35bcYnA==', 'ISC'],
  ['xmlchars', '2.2.0', 'JZnDKK8B0RCDw84FNdDAIpZK+JuJw+s7Lz8nksI7SIuU3UXJJslUthsi+uWBUYOwPFwW7W7PRLRfUKpxjtjFCw==', 'MIT'],
  ['xmllint-wasm', '5.3.0', 'sEgRXdf2t13eYCFCURmCE6h2hwleEOIS9VL/jOh9JJJnez2YXIooi2Ghm05/JZEPXyPawN8sMASPVZlmh8Sd6A==', 'MIT'],
  ['xml-formatter', '3.7.1', 'km3zE1tfiz7NE+5+h9jK2VvYsumFa6yBlTUZwnJ62IIK/wmZv2nUgu61yFsodOrRCTpjacLb7DqEabGnWlVfng==', 'MIT'],
  ['xml-parser-xo', '4.1.7', 'VsSldE7IFuRrPopjIDp4Yunw1zf12iIyD1bPHZOuUeGXbzk4RH9+eOreHqF8NbjVHL/NrS0CdWhFOSAmgEyh/A==', 'MIT'],
]

const markupPackages: Dependency[] = [
  ['vscode-html-languageservice', '5.6.2', 'ulCrSnFnfQ16YzvwnYUgEbUEl/ZG7u2eV27YhvLObSHKkb8fw1Z9cgsnUwjTEeDIdJDoTDTDpxuhQwoenoLNMg==', 'MIT'],
  ['vscode-css-languageservice', '6.3.10', 'eq5N9Er3fC4vA9zd9EFhyBG90wtCCuXgRSpAndaOgXMh1Wgep5lBgRIeDgjZBW9pa+332yC9+49cZMW8jcL3MA==', 'MIT'],
  ...protocolPackages,
  ['htmlhint', '1.9.2', 'PweWSPA1Pb+AVFIOSpIGu5KhLdmtk/uf/0CpjvrDf6XUWmdTyqUljlylwSxQ0AWLvPGcBxK2n8uISsI4lCOkBQ==', 'MIT'],
]
const vuePackages: Dependency[] = [
  ['typescript', '5.9.3', 'jl1vZzPDinLr9eUt3J/t7V6FgNEw9QjvBPdysz9KfQDD41fQrC2Y4vKQdiaUpFT4bXlb1RHhLpp8wtm6M5TgSw==', 'Apache-2.0'],
  ['@vue/language-core', '3.4.4', 'FOsM2fR/K2twyC29ZfMvAf2ldW7w5N+GX7pL7n4oyi9bJDvMC7HKLSBUq8CdKUPtcBnqlS4jC9dD1MPa0oGB2Q==', 'MIT'],
  ['@volar/language-core', '2.4.35', 'mhwxnhBiDawIGKqb6jV2fuE51LdkzqKzfztXKhjpN8KmE1foHa7zi5yRGK/lpFXiXXKgIcUdKC/Jp8ze1g9qZw==', 'MIT'],
  ['@volar/source-map', '2.4.35', 'nu5HHN/pgQQfYAi7pKanGHva9Tp/k/uKSsHF5iMM1Z2NZLd6jUrZvqbYqoph7EHn4Tp/IENDDB++gGicyPxXiA==', 'MIT'],
  ['@vue/compiler-dom', '3.5.48', 'KDOIgoJuUh6kyFpNLG7My2dqSZqlPetdjT7sFXa5WjVgWK07DlBDK17gqhb7uct/OEaxDJ9+CbQKVFbmDZiGEQ==', 'MIT'],
  ['@vue/compiler-core', '3.5.48', 'CmXQCSb3UJMwFzkKU1fHj6q/Ab36BsNwfSmeHF1L1DRNVGwkzOhVoIFtNb3oro0E24OoZWKp2mAe/LYi3wPFjg==', 'MIT'],
  ['@vue/shared', '3.5.48', 'ikUHOOKXU+tw2kbPWqEh++rIOXac/ruO7RCEn+iQV0QrtwZUTdBrfmx+i54QyNXLMx5FKxtXcX8jJolwA1WVgw==', 'MIT'],
  ['entities', '7.0.1', 'TWrgLOFUQTH994YUyl1yT4uyavY5nNB5muff+RtWaqNVCAK408b5ZnnbNAUEWLTCpum9w6arT70i1XdQ4UeOPA==', 'BSD-2-Clause'],
  ['@babel/parser', '7.29.21', 'PBD4t1z/yythmTKxpfqMBzoILri96GfWiGk/oB9N6D9dRdX+8MRgv7SWuS2JKGMgqzPv8OmCRjQndxa0y9km7Q==', 'MIT'],
  ['estree-walker', '2.0.2', 'Rfkk/Mp/DL7JVje3u18FxFujQlTNR2q6QfMSMB7AvCBx91NGj/ba3kCfza0f6dVDbw7YlRf/nDrn7pQrCCyQ/w==', 'MIT'],
  ['source-map-js', '1.3.0', 'pdUVfIWcK0kCgK831ibqkZDcL7I9zljjOu0TQFnA+fiQ6y1CYqYB7RkTOHHO45FGMg5P/Mvk/+4ToQ7gAYAL5Q==', 'BSD-3-Clause'],
  ['muggle-string', '0.4.1', 'VNTrAak/KhO2i8dqqnqnAHOa3cYBwXEZe9h+D5h/1ZqFSTEFHdM65lR7RoIqq3tBBYavsOXV84NoHXZ0AkPyqQ==', 'MIT'],
  ['path-browserify', '1.0.1', 'b7uo2UCUOYZcnF/3ID0lulOJi/bafxa1xPe7ZPsammBSpjSWQkjNxlt635YGS2MiR9GjvuXCtz2emr3jbsz98g==', 'MIT'],
  ['picomatch', '4.0.7', 'qcJu88Q2IWqJsDD529JKMdwGm/dvInW4HvQnRwiH9JtihJvzGOscDtHE3x1pBKeUOTysQ8kVmLnJ2kJu7yhcGA==', 'MIT'],
  ['alien-signals', '3.2.1', 'I8FjmltrfnDFoZedi5CG8DghVYNhzb/Ijluz7tCSJH0xpd0484Kowhbb1XDYOxfJpU1p5wnM2X54dA+IfGyD1g==', 'MIT'],
  ['@volar/typescript', '2.4.35', 'vwGTiK/ZEh72+VryIUj7MWJKFmktfsscRGJmLAT9OgymS3v5GSmsv8EkKwypRENed1KVY6VblhiQhSixm2sV1Q==', 'MIT'],
  ['vscode-uri', '3.2.0', 'm2gXo3bn0G1kT9InzMf07fTbqMbGtyckj3bH5ktLO+1Ssv+yiATZ4dhwaQv9UZWxJh6E9IFGnQyjgWVDWVBDrg==', 'MIT'],
  ['@vue/typescript-plugin', '3.4.4', 'jy0WOjhGzgDPLqCO9DrROKNyF3dMjpS+GKy/4nvXghpqAUUufbLqsJVPYSyr/WfIqfAwY2HOqGqB/tyMPArpOA==', 'MIT'],
  ['@volar/language-service', '2.4.35', '1fX84XlyaS0FJIf38/Q8MLnaFk3Xcn2EYjwRJvTHpEtRsfY51zJRbmMLbcZARaY3ggsrkBeOJthuOvdylJspwQ==', 'MIT'],
  ['vscode-languageserver-textdocument', '1.0.16', 'qeNEuOi9a3qkqRf7Gfez2WL2VwlBTLCNekHBGO9kxPVUp9XuY15yfTJ9jwvOwKI0I2MhUUfZq95NSp+LK1CLQg==', 'MIT'],
  ['@vue/language-service', '3.4.4', '4kcGQ+JPBE4jgoVu6GUIE1xbr8oucYyvydb823IGhkw8rg8OQa+mHLiFj2QeJloL9vV9EY3G6uQDZN0hO2Nynw==', 'MIT'],
  ['volar-service-typescript', '0.0.72', 'DBXIuTv6ohNxf+Lj3eanvHm/89F1rHBh7y5eREg8dicyFFpNPeLVRp1ERbevCLgnH9H1J3bdHog3RtbqE7jfGw==', 'MIT'],
  ['semver', '7.8.6', '9lpSSU4Mly3mrtruwLs1eLK6+gzbzqeBFwRNjIjE+9LuDpWdYctrQlQ3ej1Ilgi7gknpsTRnPoLP8DpCHqHIJw==', 'ISC'],
]

export const workerPackages = {
  'web-markup': markupPackages,
  'vue-language-tools': vuePackages,
  'xml-tools': xmlPackages,
  'vscode-json': jsonPackages,
  'yaml-language-server': yamlPackages,
}
export type WorkerPack = keyof typeof workerPackages

export const xmlSchema = {
  url: 'https://www.w3.org/2001/xml.xsd',
  archive: 'OLBWoHdDQLaj+lIfK6hXi9DTQHPqCgXE3XFO1KEQKNKwenTUOLFlbZ39C7mukXQdWhM8jec9/tfidPdzgWut3w==',
}

export type Tool = typeof supportCatalog[SupportGroup]['tool']
export function offlineFile(tool: Tool, version: string, url: string) {
  if (tool === 'taplo') return 'taplo-' + version + '-windows-x86_64.gz'
  const { pathname } = new URL(url)
  return pathname.slice(pathname.lastIndexOf('/') + 1)
}

type Release = { version: string; url: string; archive: string; files: string }
export const releases: Record<Tool, Release[]> = {
  'yaml-language-server': [{ version: supportCatalog.yaml.version, url: '', archive: '',
    files: '445613fa16fa1dbc8f66c98982a028e9c1ac9e21cb75a09ac64809e324864090' }],
  'xml-tools': [{ version: supportCatalog.xml.version, url: '', archive: '',
    files: 'f86b1ce4dc0d84437ca4c3d748ded6629062141ffd1b24849c2b12e4b65f409c' }],
  'vscode-json': [{ version: supportCatalog.jsonService.version, url: '', archive: '',
    files: '53bc039c9f4fb89d04743a0fb0884ce5679bc675e435dd66982ce7b3180769d8' }],
  tailwindcss: [{ version: supportCatalog.tailwind.version,
    url: 'https://registry.npmjs.org/tailwindcss/-/tailwindcss-4.3.5.tgz',
    archive: 'FcQk9BuffmEHJP2G0XmB2SplU1aLTI7j07Kunk+U74Ny+XiWOtzXz9aujFZ/avntw1e2cOv/3PkgzflQ7gX2vQ==',
    files: '4f68db5e0085da5bbfbedd41eb0ca7c68b78c88f007a3c3eb87a8afd508d5a95' }],
  'vue-language-tools': [{ version: supportCatalog.vueTypes.version, url: '', archive: '',
    files: '05fee53b7e2d3d0d420b4d99cd33ac422c9d04ed6f2569614d40ccb38d228e0b' }],
  'web-markup': [{ version: supportCatalog.html.version, url: '', archive: '',
    files: 'd9af772a0b78eb51e8d4d8e0c18204f2e225523583bca9319569e24c4debf34d' }],
  'typescript-language-server': [nodeReleases['typescript-language-server']],
  pyright: [nodeReleases.pyright],
  ruff: [ruffRelease],
  'rust-analyzer': [
    { version: '0.3.3154-standalone', url: 'https://github.com/rust-lang/rust-analyzer/releases/download/2026-12-14/rust-analyzer-x86_64-pc-windows-msvc.zip',
      archive: '257bd90f70144fd737bd05bce8a465e4935b1dbf9765bfbc451147de65f6e7e5',
      files: '786d571cd70ff7b0129e425e84bc192ef6a8494c80822586627c7299c80a69e8' },
    { version: '0.3.3146-standalone', url: 'https://github.com/rust-lang/rust-analyzer/releases/download/2026-12-07/rust-analyzer-x86_64-pc-windows-msvc.zip',
      archive: 'd64c934956b50792f121edc8286c1995c8d54ab127de6c061b6e5ded99a18fe5',
      files: '49a71bfff849f6365b4586e949d0579da7cc1e65f90eedbfbd080870a30e79af' },
  ],
  taplo: [
    { version: '0.10.0', url: 'https://github.com/tamasfe/taplo/releases/download/0.10.0/taplo-windows-x86_64.gz',
      archive: '550fdc955343f8a196447a05346ecf8827e391726e4ded577bb00a0a36cf220c',
      files: '12660d24becf05a78b39133112e91d1bd319b22b8e49660448c222a6858a6827' },
    { version: '0.9.3', url: 'https://github.com/tamasfe/taplo/releases/download/0.9.3/taplo-full-windows-x86_64.gz',
      archive: '7fe00275adbb6685bcc08d41a12dc29917970daaf41e83568a75de99739eace4',
      files: 'a0a0b60a5c9cfb419d1f1530ce0bd405caa20985e791e84ac6d39ad705578d64' },
  ],
  prettier: [
    { version: '3.10.3', url: 'https://registry.npmjs.org/prettier/-/prettier-3.10.3.tgz',
      archive: 'BTnIlluKDaNehpeqxmLdnGWzqQymkp9A7bk0oPcKBeXaTGreVa0Kc/Wmu/T1baKNCbxvDPBVCaRP4ZGCfL16QA==',
      files: '9d0fcfbfd49f279de2508d243fc8cb81a344fce25fe6a6fb9e9df4c89653d06b' },
    { version: '3.7.4', url: 'https://registry.npmjs.org/prettier/-/prettier-3.7.4.tgz',
      archive: 'v6UNi1+3hSlVvv8fSaoUbggEM5VErKmmpGA7Pl3HF8V6uKY7rvClBOJlH6yNwQtfTueNkGVpOv/mtWL9L4bgRA==',
      files: '8c98bec232dcc60aadddc910e1e2d966fed3597c79921b70373b2dbe25fd430a' },
  ],
}
