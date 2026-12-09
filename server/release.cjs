'use strict';
const version=require('../package.json').version;
module.exports=Object.freeze({version,displayVersion:version,frontendRevision:'4.9.3-ui10',requiredMigration:'254_v493_outbound_transport_corrections.sql'});
