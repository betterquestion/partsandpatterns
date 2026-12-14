declare module "*.wgsl" {
  const shader: import("./shader.ts").ShaderData;
  export default shader;
}
