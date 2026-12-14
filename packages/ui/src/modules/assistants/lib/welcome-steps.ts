export type WelcomeStep = "product" | "curveBender" | "assistant";

/** UNIT_BOUNDARY_DESCRIPTION: the welcome's steps in order. The CurveBender step says the product is free with the shared CurveBender, which is true only where the install has one, so without it the welcome has two steps. */
export function welcomeSteps(withCurveBender: boolean): WelcomeStep[] {
  return withCurveBender
    ? ["product", "curveBender", "assistant"]
    : ["product", "assistant"];
}
