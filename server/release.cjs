'use strict';
const version=require('../package.json').version;
module.exports=Object.freeze({version,displayVersion:version,frontendRevision:'4.9.2-ui12',requiredMigration:'240_v492_historical_unit_lookup.sql'});
