import { Component, f32 } from "partsandpatterns/ecs";

export const OrbitSpin = Component.Struct("OrbitSpin", {
  speed: f32(1.0),
  tiltX: f32(0.0)
});

export const PlanetMarker = Component.Tag("PlanetMarker");
