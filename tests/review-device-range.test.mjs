import test from "node:test";
import assert from "node:assert/strict";
import { particlePairs, sensorWindow } from "../web/src/twin/data/sensor-window.js";

test("device history filters the selected window and never joins two different particle times", () => {
  const row=(time,value)=>({time,value});
  const data={
    pm25:[row(6,72),row(2,5),row(4,9),row(4,10),row(3,7),row(1,1),row(5,-8),row(8,5),null],
    pm10:[row(1,1),row(2,5),row(3,12),row(4,9),row(6.01,72),row(8,5),row(2,5)],
  };
  assert.deepEqual(sensorWindow(data,"pm25",2,7),[{t:2,v:5},{t:3,v:7},{t:4,v:null},{t:6,v:72}]);
  assert.deepEqual(particlePairs(data,2,7),{pairs:2,equal:1,last:{t:3,pm25:7,pm10:12}});
  assert.deepEqual(sensorWindow({co2:[row(2,0),row(3,470),row(4,null)]},"co2",1,4),[{t:3,v:470}]);
  assert.deepEqual(sensorWindow({humidity:[row(3,112)]},"humidity",1,4),[]);
  assert.deepEqual(particlePairs({pm25:data.pm25},1,6),{pairs:0,equal:0,last:null});
  assert.deepEqual(sensorWindow(null,"temp",1,6),[]);
});
