declare module "*.css";
declare module "*.css?inline" {
  const styles: string;
  export default styles;
}
declare module "*.md?raw" {
  const text: string;
  export default text;
}
