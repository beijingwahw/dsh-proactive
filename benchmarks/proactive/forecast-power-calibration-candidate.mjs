function calibrationLoss(samples, gamma) {
  let total = 0;
  for (const sample of samples) {
    const probability = Math.min(1, Math.max(0, sample.probability)) ** gamma;
    total += (probability - sample.outcome) ** 2;
  }
  return total / samples.length;
}

export function fitPowerCalibration(samples, config) {
  if (samples.length < config.minimumSamples) {
    return {
      gamma: config.coldStartGamma,
      sampleCount: samples.length,
      loss: samples.length === 0 ? null : calibrationLoss(samples, config.coldStartGamma),
      adapted: false,
    };
  }
  const ratio = (Math.sqrt(5) - 1) / 2;
  let lower = config.gammaMin;
  let upper = config.gammaMax;
  let left = upper - ratio * (upper - lower);
  let right = lower + ratio * (upper - lower);
  let leftLoss = calibrationLoss(samples, left);
  let rightLoss = calibrationLoss(samples, right);
  for (let iteration = 0; iteration < config.goldenSectionIterations; iteration += 1) {
    if (leftLoss <= rightLoss) {
      upper = right;
      right = left;
      rightLoss = leftLoss;
      left = upper - ratio * (upper - lower);
      leftLoss = calibrationLoss(samples, left);
    } else {
      lower = left;
      left = right;
      leftLoss = rightLoss;
      right = lower + ratio * (upper - lower);
      rightLoss = calibrationLoss(samples, right);
    }
  }
  const candidates = [
    { gamma: config.gammaMin, loss: calibrationLoss(samples, config.gammaMin) },
    { gamma: config.gammaMax, loss: calibrationLoss(samples, config.gammaMax) },
    { gamma: left, loss: leftLoss },
    { gamma: right, loss: rightLoss },
    { gamma: (lower + upper) / 2, loss: calibrationLoss(samples, (lower + upper) / 2) },
  ];
  candidates.sort((a, b) => a.loss - b.loss || Math.abs(a.gamma - 1) - Math.abs(b.gamma - 1));
  return {
    gamma: candidates[0].gamma,
    sampleCount: samples.length,
    loss: candidates[0].loss,
    adapted: true,
  };
}

export function applyPowerCalibration(rawForecasts, calibration) {
  return rawForecasts.map((forecast) => {
    const rawProbability = Math.min(1, Math.max(0, forecast.probability));
    return {
      ...forecast,
      rawProbability,
      probability: rawProbability ** calibration.gamma,
      calibrationGamma: calibration.gamma,
      calibrationSampleCount: calibration.sampleCount,
    };
  });
}
