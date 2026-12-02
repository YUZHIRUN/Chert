export function javascriptDialect(language, path = '') {
  return { typescript: language === 'typescript', jsx: /\.[jt]sx$/i.test(path) }
}
